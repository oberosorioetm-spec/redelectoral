import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';
import {
  sanitizeJsonPayload,
  validateName,
  validatePassword,
  validatePhone,
  validateSyncSince,
  validateUploadedFile,
  sanitizeSpreadsheetCell,
} from '../lib/validation.mjs';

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

async function startTestApp(extraOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-5layer-'));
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
  constructor(port, ip = '') {
    this.port = port;
    this.ip = ip;
    this.cookie = '';
    this.csrf = '';
  }

  async req(method, path, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (this.ip) headers['X-Forwarded-For'] = this.ip;
    if (this.cookie) headers.Cookie = this.cookie;
    if (method !== 'GET' && this.csrf) headers['X-CSRF-Token'] = this.csrf;
    const rawBody = body !== undefined
      ? (typeof body === 'string' ? body : JSON.stringify(body))
      : null;
    if (rawBody !== null && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await rawReq(this.port, { method, path, headers, body: rawBody });
    const rawCookie = res.headers['set-cookie']?.[0];
    if (rawCookie) this.cookie = rawCookie.split(';')[0];
    let data = {};
    try { data = JSON.parse(res.body); } catch { /* binary/csv/html */ }
    if (data?.csrf) this.csrf = data.csrf;
    return { status: res.status, headers: res.headers, body: res.body, data };
  }

  async login(username, password) {
    const res = await this.req('POST', '/api/login', { username, password });
    if (res.status === 200) await this.req('GET', '/api/state');
    return res;
  }
}

async function seedCampaignWithTwoLeaders(port, admin, ip = '') {
  const campRes = await admin.req('POST', '/api/admin/campaigns', {
    name: 'Campaña Blindaje',
    candidateName: 'Ana Pérez',
    candidateDocument: '12345678',
    candidatePhone: '3001112233',
    scopeType: 'department',
    department: 'Córdoba',
  });
  assert.equal(campRes.status, 201);

  const candidate = new Client(port, ip);
  await candidate.login(campRes.data.candidateAccount.username, campRes.data.candidateAccount.temporaryPassword);
  await candidate.req('POST', '/api/change-password', { password: 'CandPassword123!', confirmPassword: 'CandPassword123!' });

  const muni = await candidate.req('POST', '/api/territories/municipalities', { name: 'Cotorra' });
  assert.equal(muni.status, 201);

  const createLeader = async (username, doc, name) => {
    const res = await candidate.req('POST', '/api/team', {
      displayName: name,
      username,
      role: 'leader',
      documentNumber: doc,
      phone: '3004445566',
      goalTarget: 50,
      temporaryPassword: 'TempLeaderPassword1!',
    });
    assert.equal(res.status, 201);
    const client = new Client(port, ip);
    await client.login(username, 'TempLeaderPassword1!');
    await client.req('POST', '/api/change-password', { password: 'RealLeaderPassword1!', confirmPassword: 'RealLeaderPassword1!' });
    return { client, member: res.data.member };
  };

  const leaderA = await createLeader('lider.alfa', '50000001', 'Líder Alfa');
  const leaderB = await createLeader('lider.beta', '50000002', 'Líder Beta');

  return { candidate, muni: muni.data.municipality, leaderA, leaderB };
}

test('Layer 1: security-check.mjs passes with expanded secret and source-map rules', () => {
  const out = execFileSync(process.execPath, [join(ROOT_DIR, 'scripts', 'security-check.mjs')], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.match(out, /SECURITY CHECK PASSED/);
});

test('Layer 2: validation module enforces bounds, types, spreadsheet neutralization, and file checks', () => {
  // sanitizeJsonPayload
  assert.throws(() => sanitizeJsonPayload(JSON.parse('{"__proto__":{"isAdmin":true}}')), /no permitidas/);
  assert.throws(() => sanitizeJsonPayload({ constructor: { prototype: {} } }), /no permitidas/);
  assert.throws(() => sanitizeJsonPayload([]), /objeto válido/);
  let deep = { a: 1 };
  for (let i = 0; i < 12; i += 1) deep = { next: deep };
  assert.throws(() => sanitizeJsonPayload(deep), /profundidad/);

  // validateName honors maxLength
  assert.equal(validateName('A'.repeat(100), 100), 'A'.repeat(100));
  assert.equal(validateName('A'.repeat(101), 100), null);
  assert.equal(validateName('Juan\u202EPerez', 100), null);
  assert.equal(validateName(['Juan'], 100), null);

  // validatePassword rejects whitespace-only and control characters
  assert.equal(validatePassword('            '), false);
  assert.equal(validatePassword('ValidPass123\x00!'), false);
  assert.equal(validatePassword('ValidPass1234!'), true);

  // validatePhone and validateSyncSince
  assert.equal(validatePhone('3001234567'), '3001234567');
  assert.equal(validatePhone('++--() '), null);
  assert.equal(validateSyncSince('abcdef012345'), 'abcdef012345');
  assert.equal(validateSyncSince('not-hex!'), null);

  // spreadsheet formula neutralization
  assert.equal(sanitizeSpreadsheetCell('=CMD|"/c calc"!A0'), `"'=CMD|""/c calc""!A0"`);
  assert.equal(sanitizeSpreadsheetCell('  +SUM(A1:A2)'), `"'  +SUM(A1:A2)"`);

  // validateUploadedFile
  const validXlsx = Buffer.from([0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  assert.equal(validateUploadedFile({
    filename: 'simpatizantes.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: validXlsx,
  }).ok, true);

  assert.equal(validateUploadedFile({
    filename: 'fake.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('not a zip'),
  }).ok, false);

  assert.equal(validateUploadedFile({
    filename: 'malware.exe',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([0x4D, 0x5A, 0x00, 0x00]),
  }).ok, false);

  assert.equal(validateUploadedFile({
    filename: 'reporte.csv.exe',
    mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n1,2'),
  }).ok, false);

  assert.equal(validateUploadedFile({
    filename: 'xss.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg></svg>'),
  }).ok, false);

  assert.equal(validateUploadedFile({
    filename: 'bad.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('nombre,doc\n<script>alert(1)</script>,123'),
  }).ok, false);

  assert.equal(validateUploadedFile({
    filename: 'nul.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from([0x61, 0x00, 0x62]),
  }).ok, false);

  assert.equal(validateUploadedFile({
    filename: 'grande.csv',
    mimeType: 'text/csv',
    buffer: Buffer.alloc(64, 0x41),
    maxBytes: 32,
  }).ok, false);

  assert.equal(validateUploadedFile({
    filename: 'valido.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('documento,nombre\n123456,Ana Perez\n'),
  }).ok, true);
});

test('Layer 2 & 3: API rejects malformed/polluted payloads, invalid query params, whitespace passwords, and logs password_changed safely', async () => {
  const env = await startTestApp();
  try {
    const admin = new Client(env.port);
    await admin.login('admin', 'AdminPassword123!');

    // Prototype pollution and non-object JSON root
    assert.equal((await admin.req('POST', '/api/admin/campaigns', '{"__proto__":{"role":"global_admin"}}')).status, 400);
    assert.equal((await admin.req('POST', '/api/admin/campaigns', '[{"name":"arr"}]')).status, 400);

    // Invalid query params
    assert.equal((await admin.req('GET', '/api/session/check?since=invalid!param')).status, 400);
    assert.equal((await admin.req('GET', '/api/admin/security-events?limit=9999')).status, 400);

    // Create campaign + leader to verify export format validation & supporter field validation
    const { candidate, muni, leaderA } = await seedCampaignWithTwoLeaders(env.port, admin);
    assert.equal((await candidate.req('GET', '/api/reports/export?scope=supporters&format=exe')).status, 400);

    // Invalid type array & control/bidi characters & invalid lookup status
    assert.equal((await leaderA.client.req('POST', '/api/supporters', {
      documentNumber: '90000001',
      fullName: ['Juan', 'Perez'],
      municipalityId: muni.id,
      acceptedSupport: true,
    })).status, 400);
    assert.equal((await leaderA.client.req('POST', '/api/supporters', {
      documentNumber: '90000002',
      fullName: 'Juan\u202EPerez',
      municipalityId: muni.id,
      acceptedSupport: true,
    })).status, 400);
    assert.equal((await leaderA.client.req('POST', '/api/supporters', {
      documentNumber: '90000003',
      fullName: 'Juan Perez',
      municipalityId: muni.id,
      apiLookupStatus: 'injected_status',
      acceptedSupport: true,
    })).status, 400);
    assert.equal((await leaderA.client.req('POST', '/api/supporters', {
      documentNumber: '90000004',
      fullName: 'X'.repeat(101),
      municipalityId: muni.id,
      acceptedSupport: true,
    })).status, 400);

    // Password change rejects whitespace-only, rotates session, and logs sanitized event
    const oldCookie = leaderA.client.cookie;
    const wsRes = await leaderA.client.req('POST', '/api/change-password', {
      currentPassword: 'RealLeaderPassword1!',
      password: '                ',
      confirmPassword: '                ',
    });
    assert.equal(wsRes.status, 400);

    const newSecret = 'NewStrongLeaderPass99!';
    const okRes = await leaderA.client.req('POST', '/api/change-password', {
      currentPassword: 'RealLeaderPassword1!',
      password: newSecret,
      confirmPassword: newSecret,
    });
    assert.equal(okRes.status, 200);
    assert.notEqual(leaderA.client.cookie, oldCookie);

    const oldCheck = await rawReq(env.port, {
      path: '/api/session/check',
      headers: { Cookie: oldCookie },
    });
    assert.equal(oldCheck.status, 401);

    const secSummary = await admin.req('GET', '/api/admin/security-events?limit=50');
    assert.equal(secSummary.status, 200);
    assert.ok((secSummary.data.countsByEvent?.password_changed || 0) >= 1);
    assert.doesNotMatch(JSON.stringify(secSummary.data), new RegExp(newSecret));
  } finally {
    await env.close();
  }
});

test('Layer 4: granular per-minute/per-hour rate limits, loop protection, and shared-IP fairness', async () => {
  const env = await startTestApp({
    trustProxy: '1',
    rateLimits: {
      exportMax: 2,
      exportHourlyMax: 2,
      passwordOpMax: 3,
      passwordOpHourlyMax: 3,
      supporterWriteMax: 2,
      supporterWriteHourlyMax: 2,
      adminWriteMax: 5,
      adminWriteHourlyMax: 10,
      lookupMax: 20,
      lookupHourlyMax: 2,
      mutationLoopMax: 2,
      mutationLoopWindowMs: 10_000,
    },
  });
  try {
    const admin = new Client(env.port, '203.0.113.50');
    await admin.login('admin', 'AdminPassword123!');
    const { candidate, muni, leaderA, leaderB } = await seedCampaignWithTwoLeaders(env.port, admin, '203.0.113.50');

    // Shared-IP fairness: leaderA exhausts supporterWriteMax (2) from 203.0.113.50
    for (let i = 1; i <= 2; i += 1) {
      const r = await leaderA.client.req('POST', '/api/supporters', {
        documentNumber: `7000000${i}`,
        fullName: `Persona Alfa ${i}`,
        municipalityId: muni.id,
        acceptedSupport: true,
      });
      assert.equal(r.status, 201);
    }
    const blockedA = await leaderA.client.req('POST', '/api/supporters', {
      documentNumber: '70000003',
      fullName: 'Persona Alfa 3',
      municipalityId: muni.id,
      acceptedSupport: true,
    });
    assert.equal(blockedA.status, 429);
    assert.ok(blockedA.headers['retry-after']);

    // leaderB on the EXACT same IP 203.0.113.50 is NOT blocked!
    const allowedB = await leaderB.client.req('POST', '/api/supporters', {
      documentNumber: '71000001',
      fullName: 'Persona Beta 1',
      municipalityId: muni.id,
      acceptedSupport: true,
    });
    assert.equal(allowedB.status, 201);

    // Export rate limit (2 per min/hour)
    assert.equal((await candidate.req('GET', '/api/reports/export?scope=supporters&format=csv')).status, 200);
    assert.equal((await candidate.req('GET', '/api/reports/export?scope=supporters&format=csv')).status, 200);
    const export429 = await candidate.req('GET', '/api/reports/export?scope=supporters&format=csv');
    assert.equal(export429.status, 429);
    assert.ok(export429.headers['retry-after']);

    // Lookup hourly quota (lookupHourlyMax = 2 even though lookupMax = 20)
    assert.equal((await leaderB.client.req('POST', '/api/supporters/lookup', { documentNumber: '80000001' })).status, 200);
    assert.equal((await leaderB.client.req('POST', '/api/supporters/lookup', { documentNumber: '80000002' })).status, 200);
    const lookup429 = await leaderB.client.req('POST', '/api/supporters/lookup', { documentNumber: '80000003' });
    assert.equal(lookup429.status, 429);

    // Password op rate limit (2 per window)
    assert.equal((await leaderB.client.req('POST', '/api/auth/reauthenticate', { currentPassword: 'wrong' })).status, 401);
    assert.equal((await leaderB.client.req('POST', '/api/auth/reauthenticate', { currentPassword: 'wrong' })).status, 401);
    assert.equal((await leaderB.client.req('POST', '/api/auth/reauthenticate', { currentPassword: 'wrong' })).status, 429);

    // Admin write rate limit (5 per min; we used 1 campaign + 1 muni + 2 leaders = 4 already? Notice muni/leaders are candidate!)
    const adminCheckMuni = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Camp Extra 1',
      candidateName: 'Luis Uno',
      candidateDocument: '22222221',
      candidatePhone: '3002222221',
      scopeType: 'department',
      department: 'Córdoba',
    });
    assert.equal(adminCheckMuni.status, 201);
    // Test mutation loop protection on candidate POST /api/territories/municipalities
    assert.equal((await candidate.req('POST', '/api/territories/municipalities', { name: 'LoopMuni' })).status, 201);
    assert.equal((await candidate.req('POST', '/api/territories/municipalities', { name: 'LoopMuni' })).status, 409);
    const loopRes = await candidate.req('POST', '/api/territories/municipalities', { name: 'LoopMuni' });
    assert.equal(loopRes.status, 429);
  } finally {
    await env.close();
  }
});

test('Layer 5: migration 016 enforces defense-in-depth RLS, role checks, immutability, and default privileges', () => {
  const sql = readFileSync(join(ROOT_DIR, 'supabase', 'migrations', '016_rls_defense_in_depth.sql'), 'utf8');

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.current_app_user_role\(\)[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = ''/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.current_app_user_role\(\) FROM PUBLIC, anon;/i);
  assert.match(sql, /REVOKE INSERT, UPDATE, DELETE ON TABLE public\.leader_localities, public\.coordinator_municipalities FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /DROP POLICY IF EXISTS leader_localities_insert_own ON public\.leader_localities;/i);
  assert.match(sql, /DROP POLICY IF EXISTS coordinator_municipalities_insert_own ON public\.coordinator_municipalities;/i);
  assert.match(sql, /REVOKE UPDATE, DELETE ON TABLE public\.audit_logs, public\.api_usage_logs FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /CREATE POLICY supporters_insert_own[\s\S]*?current_app_user_role\(\) IN \('candidate', 'chief', 'coordinator', 'leader'\)/i);
  assert.match(sql, /CREATE POLICY supporters_update_own[\s\S]*?current_app_user_role\(\) IN \('candidate', 'chief', 'coordinator', 'leader'\)/i);
  assert.match(sql, /CREATE POLICY supporters_delete_own[\s\S]*?current_app_user_role\(\) IN \('candidate', 'chief', 'coordinator', 'leader'\)/i);
  assert.match(sql, /REVOKE ALL ON TABLE public\.sessions, public\.api_config FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.replace_leader_localities\(bigint, bigint\[\]\) FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /storage_deny_anon/i);
});
