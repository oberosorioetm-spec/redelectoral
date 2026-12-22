import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

const ALL_TABLES = [
  'campaigns',
  'municipalities',
  'localities',
  'users',
  'sessions',
  'leader_localities',
  'api_config',
  'api_usage_logs',
  'coordinator_municipalities',
  'supporters',
  'audit_logs',
  'polling_stations',
  'witness_assignments',
];

const USER_POLICY_TABLES = ALL_TABLES.filter((t) => t !== 'sessions' && t !== 'api_config');

function assertStrictRlsSql(sql, label) {
  for (const table of ALL_TABLES) {
    assert.match(
      sql,
      new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`, 'i'),
      `${label}: missing ENABLE ROW LEVEL SECURITY on public.${table}`,
    );
    assert.match(
      sql,
      new RegExp(`public\\.${table}\\b[\\s\\S]*?FROM PUBLIC, anon, authenticated;`, 'i'),
      `${label}: missing REVOKE ALL from PUBLIC, anon, authenticated on public.${table}`,
    );
  }

  // sessions and api_config must NEVER have grants or policies for anon/authenticated.
  for (const privateTable of ['sessions', 'api_config']) {
    assert.doesNotMatch(
      sql,
      new RegExp(`GRANT\\s+[^;]*ON\\s+(?:TABLE\\s+)?public\\.${privateTable}\\s+TO\\s+[^;]*(?:anon|authenticated)`, 'i'),
      `${label}: private table public.${privateTable} must not grant access to anon/authenticated`,
    );
    assert.doesNotMatch(
      sql,
      new RegExp(`CREATE POLICY\\s+\\w+\\s+ON\\s+public\\.${privateTable}\\b`, 'i'),
      `${label}: private table public.${privateTable} must not expose policies to anon/authenticated`,
    );
  }

  // users GRANT SELECT must exclude password_hash; GRANT UPDATE must exclude escalation fields.
  const usersSelectMatch = sql.match(/GRANT SELECT \(([\s\S]*?)\) ON public\.users TO authenticated;/i);
  assert.ok(usersSelectMatch, `${label}: missing column-level GRANT SELECT on public.users`);
  assert.doesNotMatch(usersSelectMatch[1], /\bpassword_hash\b/i, `${label}: password_hash must never be selectable by authenticated`);

  const usersUpdateMatch = sql.match(/GRANT UPDATE \(([\s\S]*?)\) ON public\.users TO authenticated;/i);
  assert.ok(usersUpdateMatch, `${label}: missing column-level GRANT UPDATE on public.users`);
  for (const forbidden of ['role', 'campaign_id', 'blocked', 'password_hash', 'goal_target']) {
    assert.doesNotMatch(
      usersUpdateMatch[1],
      new RegExp(`\\b${forbidden}\\b`, 'i'),
      `${label}: column ${forbidden} must not be updatable by authenticated`,
    );
  }

  // Helper functions must be SECURITY DEFINER with empty search_path.
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.current_app_user_id\(\)[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = ''/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.current_app_campaign_id\(\)[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = ''/i);

  // Every user-accessible table must define at least one policy TO authenticated.
  for (const table of USER_POLICY_TABLES) {
    assert.match(
      sql,
      new RegExp(`CREATE POLICY\\s+\\w+\\s+ON\\s+public\\.${table}\\s+FOR\\s+(?:SELECT|INSERT|UPDATE|DELETE)\\s+TO authenticated\\b`, 'i'),
      `${label}: missing TO authenticated policy on public.${table}`,
    );
  }
}

test('RLS migration 014 and consolidated script enforce strict per-user isolation on all 13 tables', () => {
  const rlsSql = readFileSync(join(import.meta.dirname, '..', 'supabase', 'migrations', '014_rls_user_isolation.sql'), 'utf8');
  const fullSql = readFileSync(join(import.meta.dirname, '..', 'supabase', 'migrations', 'ALL_PENDING_004_to_014.sql'), 'utf8');

  assertStrictRlsSql(rlsSql, '014_rls_user_isolation.sql');
  assertStrictRlsSql(fullSql, 'ALL_PENDING_004_to_014.sql');
});

async function startTestApp() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-rls-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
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

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
    this.csrf = '';
  }

  async req(method, path, body) {
    const headers = {};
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
    return { status: res.status, data };
  }

  async login(username, password) {
    const res = await this.req('POST', '/api/login', { username, password });
    if (res.status === 200) await this.req('GET', '/api/state');
    return res;
  }
}

async function seedCampaign(baseUrl, admin, tag, muniName) {
  const campRes = await admin.req('POST', '/api/admin/campaigns', {
    name: `Campaña ${tag}`,
    candidateName: `Candidato ${tag}`,
    candidateDocument: tag === 'A' ? '11111111' : '22222222',
    candidatePhone: tag === 'A' ? '3001111111' : '3002222222',
    scopeType: 'department',
    department: 'Córdoba',
  });
  assert.equal(campRes.status, 201);

  const candidate = new Client(baseUrl);
  await candidate.login(campRes.data.candidateAccount.username, campRes.data.candidateAccount.temporaryPassword);
  await candidate.req('POST', '/api/change-password', { password: `CandPass${tag}123!`, confirmPassword: `CandPass${tag}123!` });

  const chiefCreate = await candidate.req('POST', '/api/candidate/chief', {
    displayName: `Jefe ${tag}`,
    username: `jefe.${tag.toLowerCase()}`,
    documentNumber: tag === 'A' ? '11111112' : '22222223',
    phone: '3003334444',
    goalTarget: 100,
    temporaryPassword: `ChiefTemp${tag}123!`,
  });
  assert.equal(chiefCreate.status, 201);
  const chief = new Client(baseUrl);
  await chief.login(`jefe.${tag.toLowerCase()}`, `ChiefTemp${tag}123!`);
  await chief.req('POST', '/api/change-password', { password: `ChiefPass${tag}123!`, confirmPassword: `ChiefPass${tag}123!` });

  const muni = await chief.req('POST', '/api/territories/municipalities', { name: muniName });
  assert.equal(muni.status, 201);
  const loc = await chief.req('POST', '/api/territories/localities', {
    municipalityId: muni.data.municipality.id,
    name: `Centro ${tag}`,
    kind: 'barrio',
  });
  assert.equal(loc.status, 201);

  const coordCreate = await chief.req('POST', '/api/team', {
    displayName: `Coord ${tag}`,
    username: `coord.${tag.toLowerCase()}`,
    role: 'coordinator',
    documentNumber: tag === 'A' ? '11111113' : '22222224',
    phone: '3004445555',
    goalTarget: 50,
    municipalityId: muni.data.municipality.id,
    temporaryPassword: `CoordPass${tag}123!`,
  });
  const leaderCreate = await chief.req('POST', '/api/team', {
    displayName: `Líder ${tag}`,
    username: `lider.${tag.toLowerCase()}`,
    role: 'leader',
    documentNumber: tag === 'A' ? '11111114' : '22222225',
    phone: '3005556666',
    goalTarget: 25,
    coordinatorId: coordCreate.data.member.id,
    temporaryPassword: `LeaderPass${tag}123!`,
  });
  const leader = new Client(baseUrl);
  await leader.login(`lider.${tag.toLowerCase()}`, `LeaderPass${tag}123!`);
  await leader.req('POST', '/api/change-password', { password: `LeaderReal${tag}123!`, confirmPassword: `LeaderReal${tag}123!` });

  const station = await chief.req('POST', '/api/polling-stations', {
    municipalityId: muni.data.municipality.id,
    name: `Puesto ${tag}`,
    tablesCount: 2,
  });
  assert.equal(station.status, 201);

  const supporter = await leader.req('POST', '/api/supporters', {
    documentNumber: tag === 'A' ? '88800001' : '88800002',
    fullName: `Simpatizante ${tag}`,
    municipalityId: muni.data.municipality.id,
    localityId: loc.data.locality.id,
    pollingPlace: `Puesto ${tag}`,
    pollingTable: '1',
    acceptedSupport: true,
  });
  assert.equal(supporter.status, 201);

  return {
    candidate,
    chief,
    leader,
    ids: {
      muniId: muni.data.municipality.id,
      locId: loc.data.locality.id,
      coordId: coordCreate.data.member.id,
      leaderId: leaderCreate.data.member.id,
      stationId: station.data.station.id,
      supporterId: supporter.data.supporter.id,
    },
  };
}

test('Server-side isolation blocks cross-campaign and cross-user mutations across all endpoints', async () => {
  const env = await startTestApp();
  try {
    const admin = new Client(env.baseUrl);
    await admin.login('admin', 'AdminPassword123!');

    const campA = await seedCampaign(env.baseUrl, admin, 'A', 'Cotorra');
    const campB = await seedCampaign(env.baseUrl, admin, 'B', 'Lorica');

    // Campaign A candidate/chief cannot edit, block, reset password, delete, or change goals for Campaign B users.
    assert.equal((await campA.candidate.req('PATCH', `/api/team/${campB.ids.leaderId}`, { displayName: 'Intruso' })).status, 404);
    assert.equal((await campA.chief.req('POST', `/api/team/${campB.ids.leaderId}/block`, { blocked: true })).status, 404);
    assert.equal((await campA.chief.req('POST', `/api/team/${campB.ids.leaderId}/reset-password`, {})).status, 404);
    assert.equal((await campA.chief.req('DELETE', `/api/team/${campB.ids.leaderId}`)).status, 404);
    assert.equal((await campA.chief.req('PATCH', `/api/goals/${campB.ids.leaderId}`, { goalTarget: 999 })).status, 404);

    // Campaign A cannot assign Campaign B's coordinator to Campaign A's leader.
    assert.equal(
      (await campA.chief.req('PATCH', `/api/team/${campA.ids.leaderId}`, { coordinatorId: campB.ids.coordId })).status,
      400,
    );

    // Campaign A cannot modify Campaign B coordinator municipality or leader localities.
    assert.equal(
      (await campA.chief.req('PUT', `/api/coordinators/${campB.ids.coordId}/municipality`, { municipalityId: campA.ids.muniId })).status,
      404,
    );
    assert.equal(
      (await campA.candidate.req('PUT', `/api/leaders/${campB.ids.leaderId}/localities`, { localityIds: [campB.ids.locId] })).status,
      404,
    );

    // Campaign A cannot delete Campaign B's polling station.
    assert.equal((await campA.chief.req('DELETE', `/api/polling-stations/${campB.ids.stationId}`)).status, 404);

    // Campaign A leader cannot edit, change status, or mark sweep on Campaign B's supporter.
    assert.equal((await campA.leader.req('PATCH', `/api/supporters/${campB.ids.supporterId}`, { fullName: 'Modificado' })).status, 404);
    assert.equal((await campA.leader.req('POST', `/api/supporters/${campB.ids.supporterId}/status`, { status: 'invalid' })).status, 404);
    assert.equal((await campA.leader.req('POST', `/api/supporters/${campB.ids.supporterId}/sweep`, { voted: true })).status, 404);

    // Campaign A chief cannot assign Campaign B's leader to Campaign A's supporter.
    assert.equal(
      (await campA.chief.req('PATCH', `/api/supporters/${campA.ids.supporterId}`, { assignedLeaderId: campB.ids.leaderId })).status,
      400,
    );
  } finally {
    await env.cleanup();
  }
});
