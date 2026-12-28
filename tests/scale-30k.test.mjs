import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { performance } from 'node:perf_hooks';
import { createSecurityGuard } from '../lib/security.mjs';
import { createAppCore, makePasswordHash } from '../lib/app-core.mjs';

const ROOT_DIR = join(import.meta.dirname, '..');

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

test('Scale 30k: security guard handles 35,000 distinct IPs with O(1) amortized eviction', () => {
  const guard = createSecurityGuard({
    quiet: true,
    enablePruneTimer: false,
    trustProxy: '1',
    rateLimits: { maxKeys: 50_000, apiMax: 120 },
  });
  const start = performance.now();
  for (let i = 0; i < 35_000; i += 1) {
    const a = (i >> 16) & 0xff;
    const b = (i >> 8) & 0xff;
    const c = i & 0xff;
    const res = guard.checkRateLimit(
      { headers: { 'x-forwarded-for': `10.${a}.${b}.${c}` }, socket: { remoteAddress: '127.0.0.1' } },
      '/api/state',
    );
    assert.equal(res.allowed, true);
  }
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 2000, `Expected 35k rate-limit checks to finish quickly, took ${elapsedMs.toFixed(1)}ms`);
  guard.close();
});

test('Scale 30k: per-request session reuse, leader PostgREST pushdown, and leader-isolated cache invalidation', async () => {
  const camp = { id: 1, name: 'Camp 30k', scope_type: 'department', department: 'Córdoba', status: 'active' };
  const adminRow = { id: 1, username: 'admin', display_name: 'Admin', role: 'global_admin', campaign_id: null, password_hash: makePasswordHash('AdminPass1234!'), must_change_password: false, blocked: false, goal_target: 0 };
  const candRow = { id: 10, username: 'cand1', display_name: 'Cand 1', role: 'candidate', campaign_id: 1, password_hash: makePasswordHash('CandPass1234!'), must_change_password: false, blocked: false, goal_target: 0 };
  const leaderA = { id: 101, username: 'lead.a', display_name: 'Leader A', role: 'leader', campaign_id: 1, password_hash: makePasswordHash('LeadPass1234!'), must_change_password: false, blocked: false, goal_target: 20 };
  const leaderB = { id: 102, username: 'lead.b', display_name: 'Leader B', role: 'leader', campaign_id: 1, password_hash: makePasswordHash('LeadPass1234!'), must_change_password: false, blocked: false, goal_target: 20 };
  const usersByName = { admin: adminRow, cand1: candRow, 'lead.a': leaderA, 'lead.b': leaderB };
  const usersById = new Map([[1, adminRow], [10, candRow], [101, leaderA], [102, leaderB]]);
  const sessions = new Map();
  let sessionLookups = 0;
  let fullUsersDownloads = 0;
  let leaderASupporterReads = 0;
  let leaderBSupporterReads = 0;
  const supporters = [];

  const fakeFetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.includes('/users?select=id,display_name,coordinator_id')) {
      fullUsersDownloads += 1;
      return new Response(JSON.stringify([...usersById.values()]), { status: 200 });
    }
    if (u.includes('/users?role=eq.global_admin')) return new Response(JSON.stringify([adminRow]), { status: 200 });
    if (u.includes('/users?username=ilike.')) {
      const m = u.match(/username=ilike\.([^&]+)/);
      const uname = m ? decodeURIComponent(m[1]).toLowerCase() : '';
      return new Response(JSON.stringify(usersByName[uname] ? [usersByName[uname]] : []), { status: 200 });
    }
    if (u.includes('/users?id=in.(')) {
      const m = u.match(/id=in\.\(([^)]+)\)/);
      const ids = m ? m[1].split(',').map(Number) : [];
      return new Response(JSON.stringify(ids.map((id) => usersById.get(id)).filter(Boolean)), { status: 200 });
    }
    if (u.includes('/users?id=eq.')) {
      const m = u.match(/id=eq\.(\d+)/);
      const row = m ? usersById.get(Number(m[1])) : null;
      return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    }
    if (u.includes('/rest/v1/sessions') && method === 'POST') {
      sessions.set(body.token_hash, { ...body, user: usersById.get(Number(body.user_id)) });
      return new Response(JSON.stringify([body]), { status: 201 });
    }
    if (u.includes('/rest/v1/sessions') && method === 'GET') {
      sessionLookups += 1;
      const m = u.match(/token_hash=eq\.([^&]+)/);
      const row = m ? sessions.get(decodeURIComponent(m[1])) : null;
      return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    }
    if (u.includes('/campaigns')) return new Response(JSON.stringify([camp]), { status: 200 });
    if (u.includes('/supporters?') && u.includes('document_number=ilike.')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u.includes('/supporters?') && u.includes('assigned_leader_id=eq.101')) {
      leaderASupporterReads += 1;
      return new Response(JSON.stringify(supporters.filter((s) => s.assigned_leader_id === 101)), { status: 200 });
    }
    if (u.includes('/supporters?') && u.includes('assigned_leader_id=eq.102')) {
      leaderBSupporterReads += 1;
      return new Response(JSON.stringify(supporters.filter((s) => s.assigned_leader_id === 102)), { status: 200 });
    }
    if (u.includes('/rest/v1/supporters') && method === 'POST') {
      const created = { id: supporters.length + 1, ...body };
      supporters.push(created);
      return new Response(JSON.stringify([created]), { status: 201 });
    }
    if (u.includes('/supporters?id=eq.')) {
      const m = u.match(/id=eq\.(\d+)/);
      const row = m ? supporters.find((s) => s.id === Number(m[1])) : null;
      return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    }
    if (u.includes('/rest/v1/supporters')) {
      return new Response(JSON.stringify(supporters), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const app = createAppCore({
    env: {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_test',
      RED_GLOBAL_ADMIN_USER: 'admin',
      RED_GLOBAL_ADMIN_PASSWORD: 'AdminPass1234!',
    },
    fetchImpl: fakeFetch,
    enforceHttps: false,
    lazyBootstrap: true,
    enableSseHeartbeat: false,
    enablePruneTimer: false,
    stateCacheTtlMs: 30_000,
    refCacheTtlMs: 30_000,
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  const login = async (username, password) => {
    const res = await rawReq(port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = JSON.parse(res.body);
    return { cookie: String(res.headers['set-cookie']?.[0] || '').split(';')[0], csrf: data.csrf };
  };

  try {
    const a = await login('lead.a', 'LeadPass1234!');
    const b = await login('lead.b', 'LeadPass1234!');
    const c = await login('cand1', 'CandPass1234!');

    // Verify per-request session reuse: exactly 1 DB session lookup per private request
    sessionLookups = 0;
    const chkA0 = await rawReq(port, { path: '/api/session/check', headers: { Cookie: a.cookie } });
    assert.equal(chkA0.status, 200);
    assert.equal(sessionLookups, 1, 'guardSession must be reused by requireSession');
    const sigA0 = JSON.parse(chkA0.body).syncSignature;

    const chkB0 = await rawReq(port, { path: '/api/session/check', headers: { Cookie: b.cookie } });
    assert.equal(chkB0.status, 200);
    const sigB0 = JSON.parse(chkB0.body).syncSignature;

    const chkC0 = await rawReq(port, { path: '/api/session/check', headers: { Cookie: c.cookie } });
    assert.equal(chkC0.status, 200);
    const sigC0 = JSON.parse(chkC0.body).syncSignature;

    assert.equal(leaderASupporterReads, 1);
    assert.equal(leaderBSupporterReads, 1);
    assert.equal(fullUsersDownloads, 0, 'Leader hydration must not download full users table');

    // Leader A creates a supporter -> Leader A and Candidate invalidate; Leader B stays cached!
    const createRes = await rawReq(port, {
      method: 'POST',
      path: '/api/supporters',
      headers: { Cookie: a.cookie, 'X-CSRF-Token': a.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentNumber: '77788899', fullName: 'Simpatizante A', acceptedSupport: true }),
    });
    assert.equal(createRes.status, 201);

    const chkA1 = JSON.parse((await rawReq(port, { path: `/api/session/check?since=${sigA0}`, headers: { Cookie: a.cookie } })).body);
    assert.equal(chkA1.changed, true);
    assert.equal(leaderASupporterReads, 2);

    const chkC1 = JSON.parse((await rawReq(port, { path: `/api/session/check?since=${sigC0}`, headers: { Cookie: c.cookie } })).body);
    assert.equal(chkC1.changed, true);

    const chkB1 = JSON.parse((await rawReq(port, { path: `/api/session/check?since=${sigB0}`, headers: { Cookie: b.cookie } })).body);
    assert.equal(chkB1.changed, false);
    assert.equal(leaderBSupporterReads, 1, 'Leader B cache must stay warm when Leader A mutates');
    assert.equal(fullUsersDownloads, 0, 'Hydrating supporter must not download full users table');
  } finally {
    await app.close();
  }
});

test('Scale 30k: migration 017 defines idempotent composite Postgres indexes', () => {
  const sql = readFileSync(join(ROOT_DIR, 'supabase', 'migrations', '017_scale_indexes_30k.sql'), 'utf8');
  for (const idx of [
    'supporters_campaign_leader_idx',
    'supporters_campaign_registered_idx',
    'supporters_campaign_doc_lower_idx',
    'supporters_witness_scope_idx',
    'users_campaign_role_idx',
    'audit_logs_campaign_id_desc_idx',
    'sessions_expires_at_idx',
  ]) {
    assert.match(sql, new RegExp(`CREATE INDEX IF NOT EXISTS ${idx}\\b`, 'i'));
  }
});
