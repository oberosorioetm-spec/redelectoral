import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';
import { createApp } from '../lib/app.mjs';
import { createSupabaseRestStore } from '../lib/supabase-store.mjs';
import { validateUploadedFile } from '../lib/validation.mjs';
import { buildXlsxBuffer } from '../lib/xlsx.mjs';
import { isAllowedHttpMethod, isBadBotUserAgent, buildSecurityHeaders } from '../lib/security.mjs';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:node') {
      return { url: 'data:text/javascript,export function handleAsNodeRequest(){ return new Response("stub", { status: 200 }); }', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { default: worker } = await import('../worker.mjs');

function rawReq(port, path, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null && typeof body !== 'string' ? JSON.stringify(body) : body;
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        ...(payload !== null && typeof body !== 'string'
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
        raw: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function startEnv(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'goventia-sec-audit-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    enforceHttps: false,
    quiet: true,
    ...extra,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  const makeClient = (ua = 'GoventiaTestClient/1.0') => {
    let cookie = '';
    let csrf = '';
    return {
      get cookie() { return cookie; },
      get csrf() { return csrf; },
      async login(username, password) {
        const res = await rawReq(port, '/api/login', {
          method: 'POST',
          headers: { 'User-Agent': ua },
          body: { username, password },
        });
        if (res.status === 200) {
          const parsed = JSON.parse(res.body);
          if (parsed.csrf) csrf = parsed.csrf;
          const setCookie = res.headers['set-cookie']?.[0];
          if (setCookie) cookie = setCookie.split(';')[0];
        }
        return res;
      },
      async changePassword(currentPassword, newPassword) {
        const res = await rawReq(port, '/api/change-password', {
          method: 'POST',
          headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'User-Agent': ua },
          body: { currentPassword, password: newPassword, confirmPassword: newPassword, csrf },
        });
        if (res.status === 200) {
          const parsed = JSON.parse(res.body);
          if (parsed.csrf) csrf = parsed.csrf;
          const setCookie = res.headers['set-cookie']?.[0];
          if (setCookie) cookie = setCookie.split(';')[0];
        }
        return res;
      },
      async req(method, path, body = null, extraHeaders = {}) {
        return rawReq(port, path, {
          method,
          headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(csrf && method !== 'GET' && method !== 'HEAD' ? { 'X-CSRF-Token': csrf } : {}),
            'User-Agent': ua,
            ...extraHeaders,
          },
          body,
        });
      },
    };
  };

  return {
    app,
    port,
    dbPath,
    makeClient,
    close: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Worker edge WAF, bot protection, method guard, and security headers protect public routes before ASSETS', async () => {
  assert.equal(isAllowedHttpMethod('GET'), true);
  assert.equal(isAllowedHttpMethod('TRACE'), false);
  assert.equal(isBadBotUserAgent('sqlmap/1.7'), true);
  assert.equal(isBadBotUserAgent('Mozilla/5.0'), false);

  const built = buildSecurityHeaders({ socket: { encrypted: true }, headers: {} }, { enforceHttps: true });
  assert.equal(built['X-Permitted-Cross-Domain-Policies'], 'none');

  let assetCalls = 0;
  const mockEnv = {
    ASSETS: {
      fetch: async () => {
        assetCalls += 1;
        return new Response('<!doctype html><html><head><title>GOVENTIA</title></head><body>OK</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      },
    },
  };

  const botRes = await worker.fetch(new Request('https://app.goventia.workers.dev/', {
    headers: { 'User-Agent': 'sqlmap/1.7' },
  }), mockEnv);
  assert.equal(botRes.status, 403);
  assert.equal(assetCalls, 0);
  assert.equal(botRes.headers.get('X-Permitted-Cross-Domain-Policies'), 'none');
  assert.equal(botRes.headers.get('X-Content-Type-Options'), 'nosniff');

  const xssRes = await worker.fetch(new Request('https://app.goventia.workers.dev/?q=<script>alert(1)</script>'), mockEnv);
  assert.equal(xssRes.status, 403);
  assert.equal(assetCalls, 0);

  const traceRes = await worker.fetch({
    url: 'https://app.goventia.workers.dev/',
    method: 'TRACE',
    headers: new Headers(),
  }, mockEnv);
  assert.equal(traceRes.status, 405);
  assert.equal(assetCalls, 0);

  const longUrl = `https://app.goventia.workers.dev/?p=${'a'.repeat(2100)}`;
  const longRes = await worker.fetch(new Request(longUrl), mockEnv);
  assert.equal(longRes.status, 414);
  assert.equal(assetCalls, 0);

  const okRes = await worker.fetch(new Request('https://app.goventia.workers.dev/'), mockEnv);
  assert.equal(okRes.status, 200);
  assert.equal(assetCalls, 1);
});

test('13-scenario pentest simulation: isolation, RBAC, IDOR, SQLi, XSS, CSRF, SSRF, uploads, exports, and immutable audit', async () => {
  const env = await startEnv({
    rateLimits: {
      loginFailMax: 5,
      loginUsernameMax: 5,
    },
  });
  try {
    const admin = env.makeClient('AdminBrowser/1.0');
    assert.equal((await admin.login('admin', 'AdminPassword123!')).status, 200);
    assert.equal((await admin.changePassword('AdminPassword123!', 'NewAdminPass!2026')).status, 200);

    // Failed login (wrong password) must NOT leak secrets or enumerate users
    const badLogin = await env.makeClient().login('admin', 'WrongSecretPass999!');
    assert.equal(badLogin.status, 401);
    const nonExistentLogin = await env.makeClient().login('no_such_user_xyz', 'WrongSecretPass999!');
    assert.equal(nonExistentLogin.status, 401);
    assert.equal(JSON.parse(badLogin.body).error, JSON.parse(nonExistentLogin.body).error);

    // Create two isolated campaigns (A and B)
    const campARes = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Alfa',
      candidateName: 'Ana Pérez',
      candidateDocument: '10001000',
      candidatePhone: '3001112233',
      scopeType: 'department',
      department: 'Córdoba',
      municipality: 'Todo el departamento',
    });
    assert.equal(campARes.status, 201);
    const campAData = JSON.parse(campARes.body);
    const campAId = campAData.campaign.id;

    const campBRes = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Beta',
      candidateName: 'Luis Gómez',
      candidateDocument: '20002000',
      candidatePhone: '3004445566',
      scopeType: 'municipality',
      department: 'Córdoba',
      municipality: 'Cereté',
    });
    assert.equal(campBRes.status, 201);
    const campBData = JSON.parse(campBRes.body);
    const campBId = campBData.campaign.id;

    // Candidate A logs in & changes password
    const candA = env.makeClient('CandA/1.0');
    assert.equal((await candA.login(campAData.candidateAccount.username, campAData.candidateAccount.temporaryPassword)).status, 200);
    assert.equal((await candA.changePassword(campAData.candidateAccount.temporaryPassword, 'CandAPass!2026')).status, 200);

    // Candidate B logs in & changes password
    const candB = env.makeClient('CandB/1.0');
    assert.equal((await candB.login(campBData.candidateAccount.username, campBData.candidateAccount.temporaryPassword)).status, 200);
    assert.equal((await candB.changePassword(campBData.candidateAccount.temporaryPassword, 'CandBPass!2026')).status, 200);

    // Territory setup: Montería and Lorica in Campaña Alfa
    const muni1Res = await candA.req('POST', '/api/territories/municipalities', { name: 'Montería' });
    assert.equal(muni1Res.status, 201);
    const muni1Id = JSON.parse(muni1Res.body).municipality.id;

    const muni2Res = await candA.req('POST', '/api/territories/municipalities', { name: 'Lorica' });
    assert.equal(muni2Res.status, 201);
    const muni2Id = JSON.parse(muni2Res.body).municipality.id;

    const loc1Res = await candA.req('POST', '/api/territories/localities', { municipalityId: muni1Id, name: 'Centro', kind: 'barrio' });
    assert.equal(loc1Res.status, 201);
    const loc1Id = JSON.parse(loc1Res.body).locality.id;

    // Scenario 2: Municipal campaign B cannot register another municipality
    const badMuniB = await candB.req('POST', '/api/territories/municipalities', { name: 'Planeta Rica' });
    assert.equal(badMuniB.status, 400);

    // Team in Campaign A: Coord1 (Montería), Leader1 (under Coord1), Leader2 (under Coord1), Witness1
    const c1Res = await candA.req('POST', '/api/team', {
      displayName: 'Carlos Coord',
      username: 'coord_alfa_1',
      role: 'coordinator',
      temporaryPassword: 'CoordPassword123!',
      municipalityIds: [muni1Id],
    });
    assert.equal(c1Res.status, 201);
    const c1Id = JSON.parse(c1Res.body).member.id;

    const l1Res = await candA.req('POST', '/api/team', {
      displayName: 'Laura Lider',
      username: 'lider_alfa_1',
      role: 'leader',
      temporaryPassword: 'Leader1Password!',
      coordinatorId: c1Id,
    });
    assert.equal(l1Res.status, 201);
    const l1Id = JSON.parse(l1Res.body).member.id;

    const l2Res = await candA.req('POST', '/api/team', {
      displayName: 'Mario Lider',
      username: 'lider_alfa_2',
      role: 'leader',
      temporaryPassword: 'Leader2Password!',
      coordinatorId: c1Id,
    });
    assert.equal(l2Res.status, 201);
    const l2Id = JSON.parse(l2Res.body).member.id;

    const w1Res = await candA.req('POST', '/api/team', {
      displayName: 'Wilmer Testigo',
      username: 'testigo_alfa_1',
      role: 'witness',
      temporaryPassword: 'Witness1Password!',
    });
    assert.equal(w1Res.status, 201);

    const coord1 = env.makeClient('Coord1/1.0');
    assert.equal((await coord1.login('coord_alfa_1', 'CoordPassword123!')).status, 200);
    assert.equal((await coord1.changePassword('CoordPassword123!', 'Coord1NewPass!26')).status, 200);

    const leader1 = env.makeClient('Leader1/1.0');
    assert.equal((await leader1.login('lider_alfa_1', 'Leader1Password!')).status, 200);
    assert.equal((await leader1.changePassword('Leader1Password!', 'Leader1NewPass!26')).status, 200);

    const leader2 = env.makeClient('Leader2/1.0');
    assert.equal((await leader2.login('lider_alfa_2', 'Leader2Password!')).status, 200);
    assert.equal((await leader2.changePassword('Leader2Password!', 'Leader2NewPass!26')).status, 200);

    const witness1 = env.makeClient('Witness1/1.0');
    assert.equal((await witness1.login('testigo_alfa_1', 'Witness1Password!')).status, 200);
    assert.equal((await witness1.changePassword('Witness1Password!', 'Witness1NewPass!26')).status, 200);

    // Leader1 registers supporter 1
    const sup1Res = await leader1.req('POST', '/api/supporters', {
      documentNumber: '12345678',
      fullName: 'Pedro Soporte',
      phone: '3007778899',
      municipalityId: muni1Id,
      localityId: loc1Id,
      acceptedSupport: true,
    });
    assert.equal(sup1Res.status, 201);
    const sup1Id = JSON.parse(sup1Res.body).supporter.id;

    // Formula-injection test supporter name (neutralized on export)
    const formulaRes = await candA.req('POST', '/api/supporters', {
      documentNumber: '87654321',
      fullName: '=CMD|calc',
      phone: '3009998877',
      municipalityId: muni2Id,
      acceptedSupport: true,
    });
    assert.equal(formulaRes.status, 201);

    // Scenario 1: Leader2 cannot read/edit Leader1's supporter
    const l2Patch = await leader2.req('PATCH', `/api/supporters/${sup1Id}`, {
      documentNumber: '12345678',
      fullName: 'Tampered',
      phone: '3007778899',
      municipalityId: muni1Id,
      acceptedSupport: true,
    });
    assert.equal(l2Patch.status, 404);
    const l2List = JSON.parse((await leader2.req('GET', '/api/supporters')).body);
    assert.equal(l2List.supporters.some((s) => s.id === sup1Id), false);

    // Scenario 2: Coord1 (Montería only) cannot register supporter in Lorica (unassigned municipality)
    const coordCrossMuni = await coord1.req('POST', '/api/supporters', {
      documentNumber: '55556666',
      fullName: 'Persona Fuera Zona',
      phone: '3001234567',
      municipalityId: muni2Id,
      acceptedSupport: true,
    });
    assert.equal(coordCrossMuni.status, 403);

    // Scenario 3: Privilege escalation blocked for non-admin roles
    assert.equal((await leader1.req('GET', '/api/admin/audit')).status, 403);
    assert.equal((await coord1.req('GET', '/api/admin/audit')).status, 403);
    assert.equal((await candA.req('GET', '/api/admin/audit')).status, 403);
    assert.equal((await witness1.req('GET', '/api/admin/audit')).status, 403);
    assert.equal((await leader1.req('GET', '/api/audit')).status, 403);
    assert.equal((await leader1.req('GET', '/api/admin/security-events')).status, 403);
    assert.equal((await coord1.req('POST', '/api/team', { displayName: 'Fake', role: 'global_admin' })).status, 403);
    assert.equal((await candA.req('POST', '/api/team', { displayName: 'Fake Admin', role: 'global_admin' })).status, 400);

    // Scenario 4: SQL Injection blocked by WAF + parameterized queries
    assert.equal((await candA.req('GET', `/api/supporters?q=${encodeURIComponent("' OR '1'='1")}`)).status, 403);
    assert.equal((await candA.req('POST', '/api/supporters', { documentNumber: '12345', fullName: "test' UNION SELECT * FROM users--", acceptedSupport: true })).status, 403);

    // PostgREST filter escaping check (mock fetch, no real network)
    const requestedUrls = [];
    const mockSupa = createSupabaseRestStore({
      url: 'https://mock.supabase.co',
      secretKey: 'sb_secret_mock',
      fetchImpl: async (u) => {
        requestedUrls.push(String(u));
        return new Response(JSON.stringify([]), { status: 200 });
      },
    });
    await mockSupa.findUserByUsername('alice,role.eq.global_admin()');
    assert.ok(requestedUrls[0].includes('username=ilike.'));
    assert.ok(!requestedUrls[0].includes('alice,role.eq.global_admin()'));

    // Scenario 5: XSS blocked by WAF + strict CSP
    const xssApi = await candA.req('POST', '/api/supporters', { documentNumber: '99887766', fullName: '<script>alert(1)</script>', acceptedSupport: true });
    assert.equal(xssApi.status, 403);
    const stateRes = await candA.req('GET', '/api/state');
    assert.match(stateRes.headers['content-security-policy'], /script-src 'self'/);
    assert.match(stateRes.headers['content-security-policy'], /script-src-attr 'none'/);
    assert.equal(stateRes.headers['x-permitted-cross-domain-policies'], 'none');

    // Scenario 6: CSRF & cross-origin blocked
    const noCsrf = await rawReq(env.port, '/api/supporters', {
      method: 'POST',
      headers: { Cookie: candA.cookie, 'User-Agent': 'CandA/1.0' },
      body: { documentNumber: '11223344', fullName: 'No Csrf', acceptedSupport: true },
    });
    assert.equal(noCsrf.status, 403);
    const badOrigin = await candA.req('POST', '/api/supporters', { documentNumber: '11223344', fullName: 'Evil Origin', acceptedSupport: true }, { Origin: 'https://evil.example' });
    assert.equal(badOrigin.status, 403);

    // Scenario 7: IDOR cross-campaign blocked
    assert.equal((await candB.req('PATCH', `/api/supporters/${sup1Id}`, { documentNumber: '12345678', fullName: 'Hijack', acceptedSupport: true })).status, 404);
    assert.equal((await candB.req('PATCH', `/api/team/${l1Id}`, { displayName: 'Hijack' })).status, 404);
    assert.equal((await candB.req('PATCH', `/api/goals/${l2Id}`, { goalTarget: 999 })).status, 404);

    // Scenario 10: Malicious file upload validation
    assert.equal(validateUploadedFile({ filename: 'payload.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZtest') }).ok, false);
    assert.equal(validateUploadedFile({ filename: 'xss.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') }).ok, false);
    assert.equal(validateUploadedFile({ filename: 'list.csv.exe', mimeType: 'text/csv', buffer: Buffer.from('a,b') }).ok, false);
    assert.equal(validateUploadedFile({ filename: 'big.csv', mimeType: 'text/csv', buffer: Buffer.alloc(6 * 1024 * 1024, 0x61) }).ok, false);
    assert.equal(validateUploadedFile({ filename: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('<script>alert(1)</script>') }).ok, false);
    assert.equal(validateUploadedFile({ filename: 'fake.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('not-a-zip') }).ok, false);
    assert.equal(validateUploadedFile({ filename: 'ok.csv', mimeType: 'text/csv', buffer: Buffer.from('doc,nombre\n1234,Ana\n') }).ok, true);

    // Scenario 11: Export RBAC, formula neutralization, and coordinator scoping
    assert.equal((await env.makeClient().req('GET', '/api/reports/export?scope=supporters&format=csv')).status, 401);
    assert.equal((await leader1.req('GET', '/api/reports/export?scope=supporters&format=csv')).status, 403);
    assert.equal((await witness1.req('GET', '/api/reports/export?scope=supporters&format=csv')).status, 403);
    assert.equal((await candA.req('GET', '/api/reports/export?scope=invalid&format=csv')).status, 400);
    assert.equal((await candA.req('GET', '/api/reports/export?scope=supporters&format=exe')).status, 400);

    const csvExport = await candA.req('GET', '/api/reports/export?scope=supporters&format=csv');
    assert.equal(csvExport.status, 200);
    assert.ok(csvExport.body.includes("'=CMD|calc"), 'CSV export must neutralize leading = formulas');

    const coordExport = await coord1.req('GET', '/api/reports/export?scope=supporters&format=csv');
    assert.equal(coordExport.status, 200);
    assert.ok(coordExport.body.includes('Pedro Soporte'));
    assert.ok(!coordExport.body.includes('=CMD|calc'), 'Coordinator export must exclude other territories');

    const xlsxBuf = buildXlsxBuffer({ sheetName: 'Test', headers: ['Nombre'], rows: [['=SUM(1,2)']] });
    assert.equal(xlsxBuf[0], 0x50);
    assert.equal(xlsxBuf[1], 0x4b);

    // Scenario 12: SSRF edge cases rejected (requires reauth already fresh for admin)
    for (const ssrfUrl of [
      'https://localhost./api',
      'https://sub.localhost/api',
      'https://metadata.google.internal./computeMetadata/v1',
      'https://metadata.goog/computeMetadata/v1',
      'https://user:pass@api.example.com/lookup',
      'https://[::ffff:169.254.169.254]/latest/meta-data/',
      'https://[fe81::1]/api',
      'https://198.18.0.1/api',
    ]) {
      const r = await admin.req('PUT', '/api/admin/api-config', {
        baseUrl: ssrfUrl,
        httpMethod: 'GET',
        docParam: 'documento',
        authType: 'none',
        timeoutMs: 3000,
      });
      assert.equal(r.status, 400, `Expected SSRF URL to be rejected: ${ssrfUrl}`);
    }

    // Valid HTTPS API config updates & logs audit WITHOUT token
    const apiOk = await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://api.example.org/consulta',
      httpMethod: 'GET',
      docParam: 'documento',
      authType: 'bearer',
      authToken: 'SUPER_SECRET_TOKEN_XYZ_987',
      timeoutMs: 5000,
    });
    assert.equal(apiOk.status, 200);
    assert.equal(apiOk.body.includes('SUPER_SECRET_TOKEN_XYZ_987'), false);

    // Admin campaign update, suspend, and delete
    assert.equal((await admin.req('PATCH', `/api/admin/campaigns/${campBId}`, {
      name: 'Campaña Beta Editada',
      candidateName: 'Luis Gómez',
      candidateDocument: '20002000',
      candidatePhone: '3004445566',
      scopeType: 'municipality',
      department: 'Córdoba',
      municipality: 'Cereté',
    })).status, 200);
    assert.equal((await admin.req('POST', `/api/admin/campaigns/${campBId}/suspend`, { suspended: true })).status, 200);
    assert.equal((await admin.req('DELETE', `/api/admin/campaigns/${campBId}`)).status, 200);

    // Logout & logout-all recorded
    assert.equal((await leader2.req('POST', '/api/logout')).status, 200);
    assert.equal((await witness1.req('POST', '/api/logout-all')).status, 200);

    // Scenario 13: Verify persistent audit logs via GET /api/admin/audit & zero secrets leaked
    const adminAuditRes = await admin.req('GET', '/api/admin/audit?limit=500');
    assert.equal(adminAuditRes.status, 200);
    const { logs } = JSON.parse(adminAuditRes.body);
    const actions = new Set(logs.map((l) => l.action));
    for (const requiredAction of [
      'auth_login_success',
      'auth_login_failed',
      'auth_logout',
      'auth_logout_all',
      'password_changed',
      'campaign_created',
      'campaign_updated',
      'campaign_suspended',
      'campaign_deleted',
      'admin_api_config_updated',
      'municipality_created',
      'locality_created',
      'team_created',
      'supporter_created',
      'report_exported',
    ]) {
      assert.ok(actions.has(requiredAction), `Expected persistent audit action "${requiredAction}"`);
    }
    const serializedAudit = JSON.stringify(logs);
    assert.equal(serializedAudit.includes('SUPER_SECRET_TOKEN_XYZ_987'), false);
    assert.equal(serializedAudit.includes('WrongSecretPass999!'), false);
    assert.equal(serializedAudit.includes('NewAdminPass!2026'), false);

    // Logs from deleted Campaign B must still exist (campaign_id set to NULL, not cascaded away)
    assert.ok(logs.some((l) => l.action === 'campaign_created' && l.entityId === campBId && l.campaignId === null));

    // Direct DB tampering attempts on audit_logs MUST fail via triggers
    const directDb = new DatabaseSync(env.dbPath);
    try {
      assert.throws(() => {
        directDb.prepare("UPDATE audit_logs SET summary = 'TAMPERED' WHERE id = (SELECT MIN(id) FROM audit_logs)").run();
      }, /append-only/i);
      assert.throws(() => {
        directDb.prepare('DELETE FROM audit_logs WHERE id = (SELECT MIN(id) FROM audit_logs)').run();
      }, /append-only/i);
    } finally {
      directDb.close();
    }

    // Scenario 8: Brute force lockout (last so IP limiter doesn't interfere with earlier logins)
    const bruteClient = env.makeClient('BruteBot/1.0');
    let lastStatus = 0;
    let retryAfter = '';
    for (let i = 0; i < 6; i += 1) {
      const r = await bruteClient.login('admin', `WrongGuess-${i}-12345!`);
      lastStatus = r.status;
      if (r.headers['retry-after']) retryAfter = r.headers['retry-after'];
    }
    assert.equal(lastStatus, 429);
    assert.ok(Number(retryAfter) > 0);
  } finally {
    await env.close();
  }
});

test('Distributed edge rate limit bindings and REQUIRE_ADMIN_MFA configuration are enforced', async () => {
  const { readFileSync } = await import('node:fs');
  const { evaluateApiGuard } = await import('../lib/route-guard.mjs');
  const wrangler = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));

  assert.equal(wrangler.vars?.REQUIRE_ADMIN_MFA, '1');
  const rlNames = new Set((wrangler.ratelimits || []).map((r) => r.name));
  assert.ok(rlNames.has('EDGE_LOGIN_RL'));
  assert.ok(rlNames.has('EDGE_API_RL'));

  const seenKeys = [];
  const blockedLogin = await worker.fetch(new Request('https://app.goventia.workers.dev/api/login', {
    method: 'POST',
    headers: { 'cf-connecting-ip': '198.51.100.77', 'user-agent': 'Mozilla/5.0' },
  }), {
    EDGE_LOGIN_RL: {
      async limit({ key }) {
        seenKeys.push(key);
        return { success: false };
      },
    },
  });
  assert.equal(blockedLogin.status, 429);
  assert.equal(blockedLogin.headers.get('retry-after'), '60');
  assert.deepEqual(seenKeys, ['auth:198.51.100.77']);

  const blockedApi = await worker.fetch(new Request('https://app.goventia.workers.dev/api/state', {
    method: 'GET',
    headers: { 'cf-connecting-ip': '198.51.100.78', 'user-agent': 'Mozilla/5.0' },
  }), {
    EDGE_API_RL: {
      async limit({ key }) {
        seenKeys.push(key);
        return { success: false };
      },
    },
  });
  assert.equal(blockedApi.status, 429);
  assert.equal(seenKeys[1], 'api:198.51.100.78');

  // global_admin with must_change_password can still change password before enrolling MFA
  const pwdCheck = evaluateApiGuard({
    method: 'POST',
    pathname: '/api/change-password',
    session: { csrf: 'tok', user: { role: 'global_admin', mfa_enabled: false, must_change_password: true } },
    csrfHeader: 'tok',
    requireAdminMfa: true,
  });
  assert.equal(pwdCheck.action, 'allow');
});
