import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';
import { createAppCore, makePasswordHash } from '../lib/app-core.mjs';
import { createSupabaseRestStore } from '../lib/supabase-store.mjs';

const ROOT_DIR = join(import.meta.dirname, '..');

function stripJsonComments(raw) {
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function rawReq(port, { path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function startSqliteApp(extraOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-cost-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    enforceHttps: false,
    quiet: true,
    ...extraOptions,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return {
    port,
    close: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

class Client {
  constructor(port) {
    this.port = port;
    this.cookie = '';
    this.csrf = '';
  }

  async req(method, path, body) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (method !== 'GET' && this.csrf) headers['X-CSRF-Token'] = this.csrf;
    const rawBody = body !== undefined ? JSON.stringify(body) : null;
    if (rawBody !== null) headers['Content-Type'] = 'application/json';
    const res = await rawReq(this.port, { method, path, headers, body: rawBody });
    const rawCookie = res.headers['set-cookie']?.[0];
    if (rawCookie) this.cookie = rawCookie.split(';')[0];
    let data = {};
    try { data = JSON.parse(res.body); } catch { /* noop */ }
    if (data?.csrf) this.csrf = data.csrf;
    return { status: res.status, headers: res.headers, data };
  }

  async login(username, password) {
    const res = await this.req('POST', '/api/login', { username, password });
    if (res.status === 200) await this.req('GET', '/api/state');
    return res;
  }
}

test('Cost audit: lookup deduplicates concurrent calls, caches hits, skips caching errors, and invalidates on config update', async () => {
  let externalCalls = 0;
  let mode = 'ok';
  const fetchImpl = async (url) => {
    externalCalls += 1;
    await new Promise((r) => setTimeout(r, 40));
    if (mode === 'error') {
      return new Response(JSON.stringify({ error: 'upstream' }), { status: 500 });
    }
    const doc = new URL(url).searchParams.get('documento');
    return new Response(JSON.stringify({
      data: {
        nombres: 'Laura',
        apellidos: 'Gómez',
        puesto_votacion: 'Puesto Central',
        mesa: doc === '10010010' ? '1' : '2',
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const env = await startSqliteApp({
    fetchImpl,
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    lookupCacheTtlMs: 60_000,
  });
  try {
    const admin = new Client(env.port);
    await admin.login('admin', 'AdminPassword123!');
    assert.equal((await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://api.censo.example/search',
      httpMethod: 'GET',
      docParam: 'documento',
      authType: 'none',
    })).status, 200);

    // 3 concurrent calls for the same document -> exactly 1 external fetch
    const [r1, r2, r3] = await Promise.all([
      admin.req('POST', '/api/supporters/lookup', { documentNumber: '10010010' }),
      admin.req('POST', '/api/supporters/lookup', { documentNumber: '10010010' }),
      admin.req('POST', '/api/supporters/lookup', { documentNumber: '10010010' }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(externalCalls, 1);
    const dedupedCount = [r1, r2, r3].filter((r) => r.data.deduped === true).length;
    assert.equal(dedupedCount, 2);

    // 4th sequential call hits cache -> still 1 external fetch
    const r4 = await admin.req('POST', '/api/supporters/lookup', { documentNumber: '10010010' });
    assert.equal(r4.status, 200);
    assert.equal(r4.data.cached, true);
    assert.equal(externalCalls, 1);

    // Transient 500 error MUST NOT be cached
    mode = 'error';
    const errRes1 = await admin.req('POST', '/api/supporters/lookup', { documentNumber: '20020020' });
    assert.equal(errRes1.status, 200);
    assert.equal(errRes1.data.status, 'error');
    assert.equal(externalCalls, 2);

    mode = 'ok';
    const retryRes = await admin.req('POST', '/api/supporters/lookup', { documentNumber: '20020020' });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data.status, 'found');
    assert.equal(externalCalls, 3);

    // Updating API config invalidates lookup cache
    assert.equal((await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://api.censo.example/search',
      httpMethod: 'GET',
      docParam: 'documento',
      authType: 'none',
    })).status, 200);
    const afterUpdate = await admin.req('POST', '/api/supporters/lookup', { documentNumber: '10010010' });
    assert.equal(afterUpdate.status, 200);
    assert.equal(afterUpdate.data.cached, false);
    assert.equal(externalCalls, 4);
  } finally {
    await env.close();
  }
});

test('Cost audit: global daily external API budget blocks uncached lookups with 429 while cached hits remain free', async () => {
  let externalCalls = 0;
  const fetchImpl = async () => {
    externalCalls += 1;
    return new Response(JSON.stringify({ data: { puesto_votacion: 'IE Norte', mesa: '3' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const env = await startSqliteApp({
    fetchImpl,
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    lookupCacheTtlMs: 60_000,
    rateLimits: { externalApiDailyMax: 2 },
  });
  try {
    const admin = new Client(env.port);
    await admin.login('admin', 'AdminPassword123!');
    assert.equal((await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://api.censo.example/search',
      httpMethod: 'GET',
      docParam: 'documento',
      authType: 'none',
    })).status, 200);

    assert.equal((await admin.req('POST', '/api/supporters/lookup', { documentNumber: '30000001' })).status, 200);
    assert.equal((await admin.req('POST', '/api/supporters/lookup', { documentNumber: '30000002' })).status, 200);
    assert.equal(externalCalls, 2);

    // Cached repeat still succeeds without consuming budget
    const cachedHit = await admin.req('POST', '/api/supporters/lookup', { documentNumber: '30000001' });
    assert.equal(cachedHit.status, 200);
    assert.equal(cachedHit.data.cached, true);
    assert.equal(externalCalls, 2);

    // 3rd distinct uncached document blocked with 429 + Retry-After
    const blocked = await admin.req('POST', '/api/supporters/lookup', { documentNumber: '30000003' });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers['retry-after']);
    assert.equal(externalCalls, 2);
  } finally {
    await env.close();
  }
});

test('Cost audit: buildStatePayload coalesces concurrent reads, caches briefly, and invalidates immediately on mutation', async () => {
  const adminRow = {
    id: 1,
    username: 'admin',
    display_name: 'Admin Global',
    role: 'global_admin',
    campaign_id: null,
    password_hash: makePasswordHash('AdminPassword123!'),
    must_change_password: false,
    blocked: false,
    goal_target: 0,
  };
  const sessions = new Map();
  const usersList = [adminRow];
  let campaignsList = [];
  let campaignReads = 0;

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.includes('/users?role=eq.global_admin')) {
      return new Response(JSON.stringify([adminRow]), { status: 200 });
    }
    if (url.includes('/users?username=ilike.')) {
      return new Response(JSON.stringify([adminRow]), { status: 200 });
    }
    if (url.includes('/rest/v1/sessions') && method === 'POST') {
      sessions.set(body.token_hash, { ...body, user: adminRow });
      return new Response(JSON.stringify([body]), { status: 201 });
    }
    if (url.includes('/rest/v1/sessions') && method === 'GET') {
      const m = url.match(/token_hash=eq\.([^&]+)/);
      const row = m ? sessions.get(decodeURIComponent(m[1])) : null;
      return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    }
    if (url.includes('/rest/v1/campaigns') && method === 'GET') {
      campaignReads += 1;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(JSON.stringify(campaignsList), { status: 200 });
    }
    if (url.includes('/rest/v1/campaigns') && method === 'POST') {
      const created = { id: 1, ...body, status: 'active' };
      campaignsList = [created];
      return new Response(JSON.stringify([created]), { status: 201 });
    }
    if (url.includes('/rest/v1/users') && method === 'POST') {
      const created = { id: usersList.length + 1, ...body, blocked: false };
      usersList.push(created);
      return new Response(JSON.stringify([created]), { status: 201 });
    }
    if (url.includes('/users?id=eq.') && method === 'GET') {
      const m = url.match(/id=eq\.(\d+)/);
      const id = m ? Number(m[1]) : 0;
      const found = usersList.find((u) => u.id === id);
      return new Response(JSON.stringify(found ? [found] : []), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const app = createAppCore({
    env: {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_test',
      RED_GLOBAL_ADMIN_USER: 'admin',
      RED_GLOBAL_ADMIN_PASSWORD: 'AdminPassword123!',
    },
    fetchImpl: fakeFetch,
    enforceHttps: false,
    lazyBootstrap: true,
    enableSseHeartbeat: false,
    enablePruneTimer: false,
    stateCacheTtlMs: 2_000,
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    const admin = new Client(port);
    const login = await admin.req('POST', '/api/login', { username: 'admin', password: 'AdminPassword123!' });
    assert.equal(login.status, 200);

    // 2 concurrent GET /api/state + 1 immediate GET /api/session/check share 1 campaigns read
    const [s1, s2] = await Promise.all([
      admin.req('GET', '/api/state'),
      admin.req('GET', '/api/state'),
    ]);
    assert.equal(s1.status, 200);
    assert.equal(s2.status, 200);
    assert.equal(campaignReads, 1);

    const chk1 = await admin.req('GET', `/api/session/check?since=${encodeURIComponent(s1.data.syncSignature)}`);
    assert.equal(chk1.status, 200);
    assert.equal(chk1.data.changed, false);
    assert.equal(campaignReads, 1);

    // Mutate campaign -> cache invalidates immediately and next check sees changed: true
    const createCamp = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Costo',
      candidateName: 'Ana Costo',
      candidateDocument: '12345678',
      candidatePhone: '3001234567',
      scopeType: 'department',
      department: 'Córdoba',
    });
    assert.equal(createCamp.status, 201);
    const chk2 = await admin.req('GET', `/api/session/check?since=${encodeURIComponent(s1.data.syncSignature)}`);
    assert.equal(chk2.status, 200);
    assert.equal(chk2.data.changed, true);
    assert.equal(chk2.data.state.campaigns.length, 1);
  } finally {
    await app.close();
  }
});

test('Cost audit: frontend polling guards and Workers log sampling are enforced', () => {
  const appJs = readFileSync(join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes('let verifySessionInFlight = null;'));
  assert.ok(appJs.includes('function scheduleStatelessPoll()'));
  assert.ok(appJs.includes('if (liveStatelessMode) return;'));
  assert.ok(appJs.includes('return 5_000;'));
  assert.ok(appJs.includes('return 15_000;'));
  assert.match(appJs, /retry-after/i);

  const wranglerRaw = readFileSync(join(ROOT_DIR, 'wrangler.jsonc'), 'utf8');
  const wrangler = JSON.parse(stripJsonComments(wranglerRaw));
  assert.ok(wrangler.observability.logs.head_sampling_rate <= 0.1);
});

test('Load fix: Supabase findSupporterByDocument queries directly without full campaign scan', async () => {
  const seenUrls = [];
  const store = createSupabaseRestStore({
    url: 'https://example.supabase.co',
    secretKey: 'sb_secret_test',
    fetchImpl: async (url) => {
      seenUrls.push(String(url));
      if (String(url).includes('/supporters?campaign_id=eq.7&document_number=ilike.')) {
        return new Response(JSON.stringify([{ id: 42 }]), { status: 200 });
      }
      if (String(url).includes('/supporters?id=eq.42')) {
        return new Response(JSON.stringify([{
          id: 42,
          campaign_id: 7,
          document_number: '100200300',
          full_name: 'Carlos Directo',
          status: 'pending',
          accepted_support: true,
        }]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    },
  });

  const found = await store.findSupporterByDocument(7, '100200300');
  assert.equal(found?.id, 42);
  assert.equal(found?.fullName, 'Carlos Directo');
  assert.ok(seenUrls.some((u) => u.includes('/supporters?campaign_id=eq.7&document_number=ilike.100200300&select=id&limit=1')));
  assert.ok(!seenUrls.some((u) => u.includes('/users?select=id,display_name,coordinator_id')));
});

test('Load fix: forged session cookie still triggers strict apiMax while valid NAT users use authIpApiMax', async () => {
  const env = await startSqliteApp({
    trustProxy: '1',
    rateLimits: { apiMax: 3, authIpApiMax: 12, apiWindowMs: 60_000 },
  });
  try {
    const sharedIp = '198.51.100.77';
    // Valid authenticated user logs in on sharedIp
    const loginRes = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': sharedIp },
      body: JSON.stringify({ username: 'admin', password: 'AdminPassword123!' }),
    });
    assert.equal(loginRes.status, 200);
    const validCookie = String(loginRes.headers['set-cookie']?.[0] || '').split(';')[0];

    // 6 authenticated requests on sharedIp all succeed (> apiMax=3, < authIpApiMax=12)
    for (let i = 0; i < 6; i += 1) {
      const ok = await rawReq(env.port, {
        path: '/api/state',
        headers: { Cookie: validCookie, 'X-Forwarded-For': sharedIp },
      });
      assert.equal(ok.status, 200);
    }

    // Forged cookie on a fresh IP CANNOT bypass strict apiMax=3
    const attackerIp = '198.51.100.88';
    const statuses = [];
    for (let i = 0; i < 5; i += 1) {
      const r = await rawReq(env.port, {
        path: '/api/state',
        headers: { Cookie: 'red_session=forged-token-value', 'X-Forwarded-For': attackerIp },
      });
      statuses.push(r.status);
    }
    assert.ok(statuses.includes(429), `Expected 429 for forged cookie flood, got ${JSON.stringify(statuses)}`);
  } finally {
    await env.close();
  }
});

test('Load fix: statePayloadCache invalidation is scoped per campaignId', async () => {
  const adminRow = {
    id: 1,
    username: 'admin',
    display_name: 'Admin',
    role: 'global_admin',
    campaign_id: null,
    password_hash: makePasswordHash('AdminPassword123!'),
    must_change_password: false,
    blocked: false,
    goal_target: 0,
  };
  const candA = {
    id: 10,
    username: 'cand.a',
    display_name: 'Cand A',
    role: 'candidate',
    campaign_id: 1,
    password_hash: makePasswordHash('CandAPassword123!'),
    must_change_password: false,
    blocked: false,
    goal_target: 0,
  };
  const candB = {
    id: 20,
    username: 'cand.b',
    display_name: 'Cand B',
    role: 'candidate',
    campaign_id: 2,
    password_hash: makePasswordHash('CandBPassword123!'),
    must_change_password: false,
    blocked: false,
    goal_target: 0,
  };
  const usersByName = { admin: adminRow, 'cand.a': candA, 'cand.b': candB };
  const campaigns = [
    { id: 1, name: 'Camp A', scope_type: 'department', department: 'Córdoba', status: 'active' },
    { id: 2, name: 'Camp B', scope_type: 'department', department: 'Sucre', status: 'active' },
  ];
  const sessions = new Map();
  let supportersA = [];
  let supporterReadsCampA = 0;
  let supporterReadsCampB = 0;

  const fakeFetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.includes('/users?role=eq.global_admin')) return new Response(JSON.stringify([adminRow]), { status: 200 });
    if (u.includes('/users?username=ilike.')) {
      const m = u.match(/username=ilike\.([^&]+)/);
      const uname = m ? decodeURIComponent(m[1]).toLowerCase() : '';
      return new Response(JSON.stringify(usersByName[uname] ? [usersByName[uname]] : []), { status: 200 });
    }
    if (u.includes('/rest/v1/sessions') && method === 'POST') {
      const owner = [adminRow, candA, candB].find((x) => x.id === Number(body.user_id));
      sessions.set(body.token_hash, { ...body, user: owner });
      return new Response(JSON.stringify([body]), { status: 201 });
    }
    if (u.includes('/rest/v1/sessions') && method === 'GET') {
      const m = u.match(/token_hash=eq\.([^&]+)/);
      const row = m ? sessions.get(decodeURIComponent(m[1])) : null;
      return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    }
    if (u.includes('/campaigns?id=eq.1')) return new Response(JSON.stringify([campaigns[0]]), { status: 200 });
    if (u.includes('/campaigns?id=eq.2')) return new Response(JSON.stringify([campaigns[1]]), { status: 200 });
    if (u.includes('/rest/v1/campaigns')) return new Response(JSON.stringify(campaigns), { status: 200 });
    if (u.includes('/supporters?') && u.includes('campaign_id=eq.1') && u.includes('document_number=ilike.')) return new Response(JSON.stringify([]), { status: 200 });
    if (u.includes('/supporters?') && u.includes('campaign_id=eq.1')) {
      supporterReadsCampA += 1;
      return new Response(JSON.stringify(supportersA), { status: 200 });
    }
    if (u.includes('/supporters?') && u.includes('campaign_id=eq.2')) {
      supporterReadsCampB += 1;
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u.includes('/rest/v1/supporters') && method === 'POST') {
      const created = { id: 99, ...body };
      supportersA = [created];
      return new Response(JSON.stringify([created]), { status: 201 });
    }
    if (u.includes('/supporters?id=eq.99')) {
      return new Response(JSON.stringify(supportersA), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const app = createAppCore({
    env: {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_test',
      RED_GLOBAL_ADMIN_USER: 'admin',
      RED_GLOBAL_ADMIN_PASSWORD: 'AdminPassword123!',
    },
    fetchImpl: fakeFetch,
    enforceHttps: false,
    lazyBootstrap: true,
    enableSseHeartbeat: false,
    enablePruneTimer: false,
    stateCacheTtlMs: 30_000,
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    const a = new Client(port);
    const b = new Client(port);
    assert.equal((await a.login('cand.a', 'CandAPassword123!')).status, 200);
    assert.equal((await b.login('cand.b', 'CandBPassword123!')).status, 200);
    assert.equal(supporterReadsCampA, 1);
    assert.equal(supporterReadsCampB, 1);

    const aState0 = await a.req('GET', '/api/state');
    const bState0 = await b.req('GET', '/api/state');
    assert.equal(supporterReadsCampA, 1);
    assert.equal(supporterReadsCampB, 1);

    // Mutate Campaign A only
    const createA = await a.req('POST', '/api/supporters', {
      documentNumber: '55566677',
      fullName: 'Simpatizante Solo A',
      acceptedSupport: true,
    });
    assert.equal(createA.status, 201);

    // Campaign A MUST refresh and see changed: true
    const aChk = await a.req('GET', `/api/session/check?since=${encodeURIComponent(aState0.data.syncSignature)}`);
    assert.equal(aChk.data.changed, true);
    assert.equal(supporterReadsCampA, 2);

    // Campaign B MUST still hit its warm cache (0 extra DB reads)
    const bChk = await b.req('GET', `/api/session/check?since=${encodeURIComponent(bState0.data.syncSignature)}`);
    assert.equal(bChk.data.changed, false);
    assert.equal(supporterReadsCampB, 1);
  } finally {
    await app.close();
  }
});
