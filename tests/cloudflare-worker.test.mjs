import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createAppCore, makePasswordHash } from '../lib/app-core.mjs';
import { encryptSecret, decryptSecret } from '../lib/security.mjs';

const ROOT_DIR = join(import.meta.dirname, '..');

function stripJsonComments(raw) {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function rawRequest(port, { path, method = 'GET', headers = {}, body = null }) {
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

test('wrangler.jsonc is valid and enables nodejs_compat, assets routing, logs, and traces without secrets', () => {
  const raw = readFileSync(join(ROOT_DIR, 'wrangler.jsonc'), 'utf8');
  const config = JSON.parse(stripJsonComments(raw));

  assert.equal(config.name, 'redelectoral');
  assert.equal(config.main, './worker.mjs');
  assert.ok(config.compatibility_date, 'compatibility_date is required');
  assert.ok(Array.isArray(config.compatibility_flags) && config.compatibility_flags.includes('nodejs_compat'));
  assert.equal(config.assets?.directory, './public');
  assert.equal(config.assets?.binding, 'ASSETS');
  assert.equal(config.assets?.not_found_handling, '404-page');
  assert.equal(config.assets?.run_worker_first, true);
  assert.equal(config.observability?.enabled, true);
  assert.equal(config.observability?.logs?.enabled, true);
  assert.equal(config.observability?.traces?.enabled, true);

  for (const forbidden of [/sb_secret_/i, /sb_publishable_/i, /eyJhbGci/, /SUPABASE_SECRET_KEY/i]) {
    assert.doesNotMatch(raw, forbidden, `wrangler.jsonc must not contain secret pattern ${forbidden}`);
  }
});

test('Workers bundle files never import node:sqlite, node:fs, or node:dns', () => {
  for (const relPath of ['lib/supabase-store.mjs', 'lib/app-core.mjs', 'lib/validation.mjs', 'lib/route-guard.mjs', 'lib/mfa.mjs', 'worker.mjs']) {
    const content = readFileSync(join(ROOT_DIR, relPath), 'utf8');
    assert.doesNotMatch(content, /from\s+['"]node:sqlite['"]/, `${relPath} must not import node:sqlite`);
    assert.doesNotMatch(content, /from\s+['"]node:fs(\/promises)?['"]/, `${relPath} must not import node:fs`);
    assert.doesNotMatch(content, /from\s+['"]node:dns(\/promises)?['"]/, `${relPath} must not import node:dns`);
  }

  const topLevelDisallowedRe = /^(?:export\s+)?(?:const|let|var)\s+[^=\n]*=\s*(?:makePasswordHash|randomBytes|setInterval|setTimeout)\s*\(|^(?:makePasswordHash|randomBytes|setInterval|setTimeout)\s*\(/m;
  for (const relPath of ['worker.mjs', 'lib/app-core.mjs', 'lib/supabase-store.mjs', 'lib/security.mjs', 'lib/validation.mjs', 'lib/route-guard.mjs', 'lib/mfa.mjs', 'lib/xlsx.mjs']) {
    const content = readFileSync(join(ROOT_DIR, relPath), 'utf8');
    assert.doesNotMatch(content, topLevelDisallowedRe, `${relPath} must not invoke RNG or timers at module top level`);
  }
});

test('createAppCore works in Cloudflare Workers mode with lazy bootstrap and stateless SSE', async () => {
  const adminPassword = 'AdminPassword123!';
  const adminUserRow = {
    id: 1,
    username: 'admin',
    display_name: 'Admin Global',
    role: 'global_admin',
    campaign_id: null,
    password_hash: makePasswordHash(adminPassword),
    must_change_password: false,
    blocked: false,
    goal_target: 0,
  };
  const sessions = new Map();
  let fetchCalls = 0;

  const fakeFetch = async (url, init = {}) => {
    fetchCalls += 1;
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (url.includes('/users?role=eq.global_admin')) {
      return new Response(JSON.stringify([{ id: 1 }]), { status: 200 });
    }
    if (url.includes('/users?username=ilike.')) {
      return new Response(JSON.stringify([adminUserRow]), { status: 200 });
    }
    if (url.includes('/rest/v1/sessions') && method === 'POST') {
      sessions.set(body.token_hash, { ...body, ...adminUserRow });
      return new Response(JSON.stringify([body]), { status: 201 });
    }
    if (url.includes('/rest/v1/sessions') && method === 'GET') {
      const m = url.match(/token_hash=eq\.([^&]+)/);
      const tokenHash = m ? decodeURIComponent(m[1]) : '';
      const row = sessions.get(tokenHash);
      if (!row) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(JSON.stringify([{
        token_hash: row.token_hash,
        user_id: adminUserRow.id,
        csrf_token: row.csrf_token,
        expires_at: row.expires_at,
        user: adminUserRow,
      }]), { status: 200 });
    }
    if (url.includes('/campaigns')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const app = createAppCore({
    env: {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_test',
      RED_GLOBAL_ADMIN_USER: 'admin',
      RED_GLOBAL_ADMIN_PASSWORD: adminPassword,
    },
    fetchImpl: fakeFetch,
    trustProxy: 'cloudflare',
    enforceHttps: true,
    lazyBootstrap: true,
    enableSseHeartbeat: false,
    enablePruneTimer: false,
    statelessSse: true,
    quiet: true,
  });

  // Zero I/O should happen before the first request in Workers mode
  assert.equal(fetchCalls, 0);
  assert.equal(app.backend, 'supabase');

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseHeaders = {
    'X-Forwarded-Proto': 'https',
    'CF-Connecting-IP': '203.0.113.10',
  };

  try {
    const health = await rawRequest(port, { path: '/api/health', headers: baseHeaders });
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.body), { ok: true, backend: 'supabase' });
    assert.ok(fetchCalls >= 1);

    const anonState = await rawRequest(port, { path: '/api/state', headers: baseHeaders });
    assert.equal(anonState.status, 200);
    assert.equal(JSON.parse(anonState.body).user, null);

    const login = await rawRequest(port, {
      path: '/api/login',
      method: 'POST',
      headers: { ...baseHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: adminPassword }),
    });
    assert.equal(login.status, 200);
    const setCookie = String(login.headers['set-cookie']?.[0] || '');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    const cookieHeader = setCookie.split(';')[0];

    const events = await rawRequest(port, {
      path: '/api/events',
      headers: { ...baseHeaders, Cookie: cookieHeader },
    });
    assert.equal(events.status, 200);
    assert.match(String(events.headers['content-type']), /text\/event-stream/i);
    assert.match(events.body, /event: ready/);
    assert.match(events.body, /"stateless":true/);
  } finally {
    await app.close();
  }
});

test('decryptSecret supports dedicated APP_ENCRYPTION_KEY with legacy key fallback', () => {
  const legacyEncrypted = encryptSecret('tok-legacy-123', 'old-secret');
  const dedicatedEncrypted = encryptSecret('tok-new-456', 'new-dedicated-key');

  assert.equal(decryptSecret(legacyEncrypted, 'new-dedicated-key', 'old-secret'), 'tok-legacy-123');
  assert.equal(decryptSecret(legacyEncrypted, 'new-dedicated-key', 'wrong-key'), null);
  assert.equal(decryptSecret(dedicatedEncrypted, 'new-dedicated-key', 'old-secret'), 'tok-new-456');
});
