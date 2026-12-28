import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';
import { createAppCore, makePasswordHash } from '../lib/app-core.mjs';

function rawReq(port, { path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function startSqliteApp(extraOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-audit-'));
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
    app,
    port,
    close: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function loginAs(port, username, password, extraHeaders = {}) {
  const res = await rawReq(port, {
    path: '/api/login',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${username}: ${res.body}`);
  const parsed = JSON.parse(res.body);
  const cookie = String(res.headers['set-cookie']?.[0] || '').split(';')[0];
  return { user: parsed.user, csrf: parsed.csrf, cookie };
}

test('Audit: upstream Supabase/PostgREST errors never leak internal details to clients', async () => {
  const fakeFetch = async (url, init = {}) => {
    if (url.includes('/users?role=eq.global_admin')) {
      return new Response(JSON.stringify([{ id: 1 }]), { status: 200 });
    }
    if (url.includes('/users?username=ilike.')) {
      return new Response(JSON.stringify({
        code: '42703',
        message: 'column users.secret_internal_col does not exist',
      }), { status: 400 });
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
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    const res = await rawReq(port, {
      path: '/api/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'AdminPassword123!' }),
    });
    assert.equal(res.status, 500);
    const body = JSON.parse(res.body);
    assert.equal(body.error, 'Ocurrió un error interno.');
    assert.doesNotMatch(res.body, /secret_internal_col|42703|column/i);
  } finally {
    await app.close();
  }
});

test('Audit: resolveSessionCampaign never falls back to Campaign #1 when assigned campaign is missing', async () => {
  const leaderRow = {
    id: 22,
    username: 'lider.orphan',
    display_name: 'Lider Huérfano',
    role: 'leader',
    campaign_id: 999,
    password_hash: makePasswordHash('LeaderPass1234!'),
    must_change_password: false,
    blocked: false,
    goal_target: 0,
  };
  const sessions = new Map();
  let hitGlobalCampaignFallback = false;

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.includes('/users?role=eq.global_admin')) return new Response(JSON.stringify([{ id: 1 }]), { status: 200 });
    if (url.includes('/users?username=ilike.')) return new Response(JSON.stringify([leaderRow]), { status: 200 });
    if (url.includes('/campaigns?id=eq.999')) return new Response(JSON.stringify([]), { status: 200 });
    if (url.includes('/campaigns?id=eq.1')) {
      hitGlobalCampaignFallback = true;
      return new Response(JSON.stringify([{ id: 1, name: 'Campaña Ajena #1', status: 'active' }]), { status: 200 });
    }
    if (url.includes('/rest/v1/sessions') && method === 'POST') {
      sessions.set(body.token_hash, body);
      return new Response(JSON.stringify([body]), { status: 201 });
    }
    if (url.includes('/rest/v1/sessions') && method === 'GET') {
      const m = url.match(/token_hash=eq\.([^&]+)/);
      const row = sessions.get(m ? decodeURIComponent(m[1]) : '');
      if (!row) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(JSON.stringify([{ ...row, user: leaderRow }]), { status: 200 });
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
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    const login = await loginAs(port, 'lider.orphan', 'LeaderPass1234!');
    const state = await rawReq(port, {
      path: '/api/state',
      headers: { Cookie: login.cookie },
    });
    assert.equal(state.status, 200);
    assert.equal(hitGlobalCampaignFallback, false, 'Must not fall back to Campaign #1');
    assert.equal(JSON.parse(state.body).campaign, null);
  } finally {
    await app.close();
  }
});

test('Audit: session fixation defense, logout-all, and admin session revocation', async () => {
  const env = await startSqliteApp();
  try {
    const admin1 = await loginAs(env.port, 'admin', 'AdminPassword123!');
    // Logging in again carrying old cookie must invalidate old token
    const admin2 = await loginAs(env.port, 'admin', 'AdminPassword123!', { Cookie: admin1.cookie });
    const oldState = await rawReq(env.port, { path: '/api/state', headers: { Cookie: admin1.cookie } });
    assert.equal(JSON.parse(oldState.body).user, null, 'Old session must be invalidated on re-login');

    // Create a campaign + candidate account
    const campRes = await rawReq(env.port, {
      path: '/api/admin/campaigns',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin2.cookie, 'X-CSRF-Token': admin2.csrf },
      body: JSON.stringify({
        name: 'Campaña Segura',
        candidateName: 'Laura Gómez',
        candidateDocument: '1010101010',
        candidatePhone: '3001234567',
        department: 'Córdoba',
        municipality: 'Montería',
      }),
    });
    assert.equal(campRes.status, 201);
    const campData = JSON.parse(campRes.body);
    const candTempPass = campData.candidateAccount.temporaryPassword;
    const candUser = campData.candidateAccount.username;
    const candId = campData.candidateAccount.id;

    // Candidate logs in from two devices and changes temp password
    const candDev1 = await loginAs(env.port, candUser, candTempPass);
    const pwChange = await rawReq(env.port, {
      path: '/api/change-password',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: candDev1.cookie, 'X-CSRF-Token': candDev1.csrf },
      body: JSON.stringify({
        csrf: candDev1.csrf,
        password: 'NewCandidatePassword123!',
        confirmPassword: 'NewCandidatePassword123!',
      }),
    });
    assert.equal(pwChange.status, 200);
    const candCookieA = String(pwChange.headers['set-cookie']?.[0] || '').split(';')[0];
    const candCsrfA = JSON.parse(pwChange.body).csrf;
    const candDevB = await loginAs(env.port, candUser, 'NewCandidatePassword123!');

    // Candidate cannot call admin revoke-sessions
    const forbiddenRevoke = await rawReq(env.port, {
      path: `/api/admin/users/${candId}/revoke-sessions`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: candCookieA, 'X-CSRF-Token': candCsrfA },
      body: '{}',
    });
    assert.equal(forbiddenRevoke.status, 403);

    // Admin revokes all candidate sessions -> both devices kicked out
    const adminRevoke = await rawReq(env.port, {
      path: `/api/admin/users/${candId}/revoke-sessions`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin2.cookie, 'X-CSRF-Token': admin2.csrf },
      body: '{}',
    });
    assert.equal(adminRevoke.status, 200);
    assert.equal(JSON.parse((await rawReq(env.port, { path: '/api/state', headers: { Cookie: candCookieA } })).body).user, null);
    assert.equal(JSON.parse((await rawReq(env.port, { path: '/api/state', headers: { Cookie: candDevB.cookie } })).body).user, null);

    // Self logout-all clears both sessions
    const candDevC = await loginAs(env.port, candUser, 'NewCandidatePassword123!');
    const candDevD = await loginAs(env.port, candUser, 'NewCandidatePassword123!');
    const logoutAll = await rawReq(env.port, {
      path: '/api/logout-all',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: candDevC.cookie, 'X-CSRF-Token': candDevC.csrf },
      body: '{}',
    });
    assert.equal(logoutAll.status, 200);
    assert.equal(JSON.parse((await rawReq(env.port, { path: '/api/state', headers: { Cookie: candDevC.cookie } })).body).user, null);
    assert.equal(JSON.parse((await rawReq(env.port, { path: '/api/state', headers: { Cookie: candDevD.cookie } })).body).user, null);
  } finally {
    await env.close();
  }
});

test('Audit: CORS allowlist enforces allowed origins and rejects unauthorized origins', async () => {
  const env = await startSqliteApp({
    env: { ALLOWED_ORIGINS: 'https://panel.redelectoral.example' },
  });
  try {
    const allowedPreflight = await rawReq(env.port, {
      path: '/api/state',
      method: 'OPTIONS',
      headers: { Origin: 'https://panel.redelectoral.example' },
    });
    assert.equal(allowedPreflight.status, 204);
    assert.equal(allowedPreflight.headers['access-control-allow-origin'], 'https://panel.redelectoral.example');
    assert.equal(allowedPreflight.headers['access-control-allow-credentials'], 'true');

    const badPreflight = await rawReq(env.port, {
      path: '/api/state',
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(badPreflight.status, 403);
    assert.equal(badPreflight.headers['access-control-allow-origin'], undefined);

    const badPost = await rawReq(env.port, {
      path: '/api/login',
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong' }),
    });
    assert.equal(badPost.status, 403);

    const badGet = await rawReq(env.port, {
      path: '/api/state',
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(badGet.status, 200);
    assert.equal(badGet.headers['access-control-allow-origin'], undefined);
  } finally {
    await env.close();
  }
});

test('Audit: per-user rate limit triggers across IP changes and multi-byte UTF-8 body >32KB returns 413', async () => {
  const env = await startSqliteApp({
    trustProxy: 'cloudflare',
    rateLimits: { userApiMax: 2, userApiWindowMs: 60_000, apiMax: 100 },
  });
  try {
    const admin = await loginAs(env.port, 'admin', 'AdminPassword123!', { 'CF-Connecting-IP': '198.51.100.1' });

    const r1 = await rawReq(env.port, { path: '/api/metrics/summary', headers: { Cookie: admin.cookie, 'CF-Connecting-IP': '198.51.100.2' } });
    const r2 = await rawReq(env.port, { path: '/api/metrics/summary', headers: { Cookie: admin.cookie, 'CF-Connecting-IP': '198.51.100.3' } });
    const r3 = await rawReq(env.port, { path: '/api/metrics/summary', headers: { Cookie: admin.cookie, 'CF-Connecting-IP': '198.51.100.4' } });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    assert.ok(Number(r3.headers['retry-after']) >= 1);

    // 10,000 '€' chars = 10,000 JS chars but 30,000 UTF-8 bytes; 12,000 '€' = 36,000 bytes > 32,768
    const oversizedUtf8 = JSON.stringify({ note: '€'.repeat(12_000) });
    assert.ok(Buffer.byteLength(oversizedUtf8, 'utf8') > 32_768);
    const bigRes = await rawReq(env.port, {
      path: '/api/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.99' },
      body: oversizedUtf8,
    });
    assert.equal(bigRes.status, 413);
  } finally {
    await env.close();
  }
});

test('Audit: attack strikes trigger proportional temp IP block while normal 401 typos do not; security-events is admin-only and sanitized', async () => {
  const env = await startSqliteApp({
    trustProxy: 'cloudflare',
    rateLimits: { attackStrikeMax: 3, attackStrikeWindowMs: 60_000, tempBlockMs: 60_000, loginFailMax: 20, apiMax: 200 },
  });
  try {
    // Unauthenticated access to security-events -> 401
    const unauth = await rawReq(env.port, { path: '/api/admin/security-events', headers: { 'CF-Connecting-IP': '203.0.113.5' } });
    assert.equal(unauth.status, 401);

    // Normal wrong password attempts should NOT cause temp_ip_blocked attack lockout
    for (let i = 0; i < 5; i += 1) {
      const typo = await rawReq(env.port, {
        path: '/api/login',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.20' },
        body: JSON.stringify({ username: 'admin', password: 'WrongPassword123!' }),
      });
      assert.equal(typo.status, 401);
    }
    const stillOk = await rawReq(env.port, { path: '/api/state', headers: { 'CF-Connecting-IP': '203.0.113.20' } });
    assert.equal(stillOk.status, 200);

    // Repeated WAF/scanner strikes from attacker IP -> temp blocked with 429
    for (let i = 0; i < 4; i += 1) {
      await rawReq(env.port, { path: '/wp-admin/index.php', headers: { 'CF-Connecting-IP': '203.0.113.77' } });
    }
    const blocked = await rawReq(env.port, { path: '/api/state', headers: { 'CF-Connecting-IP': '203.0.113.77' } });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);

    // /api/health remains exempt from temp IP block
    const health = await rawReq(env.port, { path: '/api/health', headers: { 'CF-Connecting-IP': '203.0.113.77' } });
    assert.equal(health.status, 200);

    // Admin sees sanitized security summary
    const admin = await loginAs(env.port, 'admin', 'AdminPassword123!', { 'CF-Connecting-IP': '203.0.113.5' });
    const summaryRes = await rawReq(env.port, {
      path: '/api/admin/security-events',
      headers: { Cookie: admin.cookie, 'CF-Connecting-IP': '203.0.113.5' },
    });
    assert.equal(summaryRes.status, 200);
    const summary = JSON.parse(summaryRes.body);
    assert.ok(summary.countsByEvent.waf_url_blocked >= 3);
    assert.ok(summary.countsByEvent.temp_ip_blocked >= 1);
    assert.ok(summary.activeTempBlocks.some((b) => b.ip === '203.0.113.77'));
    assert.doesNotMatch(summaryRes.body, /AdminPassword123!|WrongPassword123!|red_session=/);
  } finally {
    await env.close();
  }
});
