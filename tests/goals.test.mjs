import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

async function startTestApp() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-goals-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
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

async function setupHierarchy(baseUrl) {
  const admin = new Client(baseUrl);
  assert.equal((await admin.login('admin', 'AdminPassword123!')).status, 200);

  const candCreate = await admin.req('POST', '/api/admin/campaigns', {
    name: 'Unidos por Córdoba',
    candidateName: 'Laura Gómez',
    candidateDocument: '10101010',
    candidatePhone: '3001112233',
    scopeType: 'department',
    department: 'Córdoba',
  });
  assert.equal(candCreate.status, 201);

  const candidate = new Client(baseUrl);
  await candidate.login(candCreate.data.candidateAccount.username, candCreate.data.candidateAccount.temporaryPassword);
  await candidate.req('POST', '/api/change-password', { password: 'CandidatePass123!', confirmPassword: 'CandidatePass123!' });

  const chiefRes = await candidate.req('POST', '/api/candidate/chief', {
    displayName: 'Carlos Ruiz',
    username: 'carlos.jefe',
    documentNumber: '20202020',
    phone: '3002223344',
    goalTarget: 200,
    temporaryPassword: 'ChiefTempPass123!',
  });
  const chief = new Client(baseUrl);
  await chief.login('carlos.jefe', 'ChiefTempPass123!');
  await chief.req('POST', '/api/change-password', { password: 'ChiefRealPass123!', confirmPassword: 'ChiefRealPass123!' });

  const m1 = await chief.req('POST', '/api/territories/municipalities', { name: 'Montería' });
  const m2 = await chief.req('POST', '/api/territories/municipalities', { name: 'Cereté' });
  const loc1 = await chief.req('POST', '/api/territories/localities', { municipalityId: m1.data.municipality.id, name: 'Centro', kind: 'barrio' });

  const c1 = await chief.req('POST', '/api/team', {
    displayName: 'Coord Uno', username: 'coord.uno', role: 'coordinator',
    documentNumber: '30303031', phone: '3003331111', goalTarget: 100,
    municipalityId: m1.data.municipality.id, temporaryPassword: 'CoordUnoPass123!',
  });
  const c2 = await chief.req('POST', '/api/team', {
    displayName: 'Coord Dos', username: 'coord.dos', role: 'coordinator',
    documentNumber: '30303032', phone: '3003332222', goalTarget: 80,
    municipalityId: m2.data.municipality.id, temporaryPassword: 'CoordDosPass123!',
  });

  const l1 = await chief.req('POST', '/api/team', {
    displayName: 'Líder Uno', username: 'lider.uno', role: 'leader',
    documentNumber: '40404041', phone: '3004441111', goalTarget: 50,
    coordinatorId: c1.data.member.id, temporaryPassword: 'LiderUnoPass123!',
  });
  const l2 = await chief.req('POST', '/api/team', {
    displayName: 'Líder Dos', username: 'lider.dos', role: 'leader',
    documentNumber: '40404042', phone: '3004442222', goalTarget: 40,
    coordinatorId: c2.data.member.id, temporaryPassword: 'LiderDosPass123!',
  });

  const coord1 = new Client(baseUrl);
  await coord1.login('coord.uno', 'CoordUnoPass123!');
  await coord1.req('POST', '/api/change-password', { password: 'CoordUnoReal123!', confirmPassword: 'CoordUnoReal123!' });
  await coord1.req('PUT', `/api/leaders/${l1.data.member.id}/localities`, { localityIds: [loc1.data.locality.id] });

  const leader1 = new Client(baseUrl);
  await leader1.login('lider.uno', 'LiderUnoPass123!');
  await leader1.req('POST', '/api/change-password', { password: 'LiderUnoReal123!', confirmPassword: 'LiderUnoReal123!' });

  return {
    candidate, chief, coord1, leader1,
    ids: {
      m1: m1.data.municipality.id,
      loc1: loc1.data.locality.id,
      chief: chiefRes.data.chief.id,
      c1: c1.data.member.id,
      c2: c2.data.member.id,
      l1: l1.data.member.id,
      l2: l2.data.member.id,
    },
  };
}

test('#23 Chief, candidate, and supervising coordinator can assign and update goals with boundary validation', async () => {
  const env = await startTestApp();
  try {
    const { candidate, chief, coord1, leader1, ids } = await setupHierarchy(env.baseUrl);

    // Chief updates coordinator & leader goal via PATCH /api/goals/:id
    const updCoord = await chief.req('PATCH', `/api/goals/${ids.c1}`, { goalTarget: 150 });
    assert.equal(updCoord.status, 200);
    assert.equal(updCoord.data.member.goalTarget, 150);

    const updLeaderByCandidate = await candidate.req('PATCH', `/api/goals/${ids.l1}`, { goalTarget: 75 });
    assert.equal(updLeaderByCandidate.status, 200);
    assert.equal(updLeaderByCandidate.data.member.goalTarget, 75);

    // Coordinator can adjust their own supervised leader's goal
    const updOwnLeader = await coord1.req('PATCH', `/api/goals/${ids.l1}`, { goalTarget: 90 });
    assert.equal(updOwnLeader.status, 200);
    assert.equal(updOwnLeader.data.member.goalTarget, 90);

    // Coordinator CANNOT adjust another coordinator's leader or another coordinator
    const forbiddenLeader = await coord1.req('PATCH', `/api/goals/${ids.l2}`, { goalTarget: 10 });
    assert.equal(forbiddenLeader.status, 403);
    const forbiddenCoord = await coord1.req('PATCH', `/api/goals/${ids.c2}`, { goalTarget: 10 });
    assert.equal(forbiddenCoord.status, 403);

    // Leader cannot update any goal
    const forbiddenByLeader = await leader1.req('PATCH', `/api/goals/${ids.l1}`, { goalTarget: 5 });
    assert.equal(forbiddenByLeader.status, 403);

    // Negative / non-integer goals are rejected
    const badNeg = await chief.req('PATCH', `/api/goals/${ids.l1}`, { goalTarget: -1 });
    assert.equal(badNeg.status, 400);
    const badFloat = await chief.req('PATCH', `/api/goals/${ids.l1}`, { goalTarget: 12.5 });
    assert.equal(badFloat.status, 400);
  } finally {
    await env.cleanup();
  }
});

test('#24 State exposes goalTarget and goal progress excludes invalid and retired supporters', async () => {
  const env = await startTestApp();
  try {
    const { chief, coord1, leader1, ids } = await setupHierarchy(env.baseUrl);

    // Session state exposes own goalTarget for leader and coordinator
    const coordState = await coord1.req('GET', '/api/state');
    assert.equal(coordState.data.user.goalTarget, 100);
    const leaderState = await leader1.req('GET', '/api/state');
    assert.equal(leaderState.data.user.goalTarget, 50);

    // Leader1 registers 1 verified supporter and 1 pending supporter
    const s1 = await leader1.req('POST', '/api/supporters', {
      documentNumber: '90010001',
      fullName: 'Simpatizante Verificado',
      municipalityId: ids.m1,
      localityId: ids.loc1,
      pollingPlace: 'Colegio Nacional',
      pollingTable: '4',
      acceptedSupport: true,
    });
    assert.equal(s1.status, 201);
    assert.equal(s1.data.supporter.status, 'verified');

    const s2 = await leader1.req('POST', '/api/supporters', {
      documentNumber: '90010002',
      fullName: 'Simpatizante Pendiente',
      acceptedSupport: true,
    });
    assert.equal(s2.status, 201);
    assert.equal(s2.data.supporter.status, 'pending');

    let lState = await leader1.req('GET', '/api/state');
    assert.equal(lState.data.supportersSummary.eligible, 2);

    // Marking s1 invalid drops eligible count from 2 to 1
    assert.equal((await coord1.req('POST', `/api/supporters/${s1.data.supporter.id}/status`, { status: 'invalid' })).status, 200);
    lState = await leader1.req('GET', '/api/state');
    assert.equal(lState.data.supportersSummary.eligible, 1);
    assert.equal(lState.data.supportersSummary.invalid, 1);

    // Retiring s2 drops eligible count to 0
    assert.equal((await leader1.req('POST', `/api/supporters/${s2.data.supporter.id}/status`, { status: 'retired' })).status, 200);
    lState = await leader1.req('GET', '/api/state');
    assert.equal(lState.data.supportersSummary.eligible, 0);
    assert.equal(lState.data.supportersSummary.retired, 1);

    // Coordinator reactivating s2 restores eligible count to 1
    assert.equal((await coord1.req('POST', `/api/supporters/${s2.data.supporter.id}/status`, { status: 'verified' })).status, 200);
    const cState = await chief.req('GET', '/api/state');
    assert.equal(cState.data.supportersSummary.eligible, 1);
  } finally {
    await env.cleanup();
  }
});
