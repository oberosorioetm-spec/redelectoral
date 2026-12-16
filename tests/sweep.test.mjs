import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

async function startTestApp() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-sweep-'));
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

async function setupHierarchy(baseUrl) {
  const admin = new Client(baseUrl);
  await admin.login('admin', 'AdminPassword123!');

  const candCreate = await admin.req('POST', '/api/admin/campaigns', {
    name: 'Unidos por Cotorra',
    candidateName: 'Ober Osorio',
    candidateDocument: '10101010',
    candidatePhone: '3001112233',
    scopeType: 'department',
    department: 'Córdoba',
  });
  const candidate = new Client(baseUrl);
  await candidate.login(candCreate.data.candidateAccount.username, candCreate.data.candidateAccount.temporaryPassword);
  await candidate.req('POST', '/api/change-password', { password: 'CandidatePass123!', confirmPassword: 'CandidatePass123!' });

  await candidate.req('POST', '/api/candidate/chief', {
    displayName: 'Carlos Jefe',
    username: 'carlos.jefe',
    documentNumber: '20202020',
    phone: '3002223344',
    goalTarget: 200,
    temporaryPassword: 'ChiefTempPass123!',
  });
  const chief = new Client(baseUrl);
  await chief.login('carlos.jefe', 'ChiefTempPass123!');
  await chief.req('POST', '/api/change-password', { password: 'ChiefRealPass123!', confirmPassword: 'ChiefRealPass123!' });

  const m1 = await chief.req('POST', '/api/territories/municipalities', { name: 'Cotorra' });
  const loc1 = await chief.req('POST', '/api/territories/localities', { municipalityId: m1.data.municipality.id, name: 'Centro', kind: 'barrio' });

  const c1 = await chief.req('POST', '/api/team', {
    displayName: 'Coord Uno', username: 'coord.uno', role: 'coordinator',
    documentNumber: '30303031', phone: '3003331111', goalTarget: 100,
    municipalityId: m1.data.municipality.id, temporaryPassword: 'CoordUnoPass123!',
  });
  const l1 = await chief.req('POST', '/api/team', {
    displayName: 'Líder Uno', username: 'lider.uno', role: 'leader',
    documentNumber: '40404041', phone: '3004441111', goalTarget: 50,
    coordinatorId: c1.data.member.id, temporaryPassword: 'LiderUnoPass123!',
  });
  const l2 = await chief.req('POST', '/api/team', {
    displayName: 'Líder Dos', username: 'lider.dos', role: 'leader',
    documentNumber: '40404042', phone: '3004442222', goalTarget: 40,
    coordinatorId: c1.data.member.id, temporaryPassword: 'LiderDosPass123!',
  });

  const coord1 = new Client(baseUrl);
  await coord1.login('coord.uno', 'CoordUnoPass123!');
  await coord1.req('POST', '/api/change-password', { password: 'CoordUnoReal123!', confirmPassword: 'CoordUnoReal123!' });
  await coord1.req('PUT', `/api/leaders/${l1.data.member.id}/localities`, { localityIds: [loc1.data.locality.id] });

  const leader1 = new Client(baseUrl);
  await leader1.login('lider.uno', 'LiderUnoPass123!');
  await leader1.req('POST', '/api/change-password', { password: 'LiderUnoReal123!', confirmPassword: 'LiderUnoReal123!' });

  const leader2 = new Client(baseUrl);
  await leader2.login('lider.dos', 'LiderDosPass123!');
  await leader2.req('POST', '/api/change-password', { password: 'LiderDosReal123!', confirmPassword: 'LiderDosReal123!' });

  return { admin, candidate, chief, coord1, leader1, leader2, ids: { m1: m1.data.municipality.id, loc1: loc1.data.locality.id } };
}

test('#33, #34 Electoral sweep marks/undoes verified supporters, enforces role/status rules, and computes table totals automatically', async () => {
  const env = await startTestApp();
  try {
    const { admin, candidate, chief, coord1, leader1, leader2, ids } = await setupHierarchy(env.baseUrl);

    const v1 = await leader1.req('POST', '/api/supporters', {
      documentNumber: '55500001',
      fullName: 'María Verificada',
      municipalityId: ids.m1,
      localityId: ids.loc1,
      pollingPlace: 'I.E. El Carmen',
      pollingTable: '1',
      acceptedSupport: true,
    });
    assert.equal(v1.status, 201);

    const v2 = await leader1.req('POST', '/api/supporters', {
      documentNumber: '55500002',
      fullName: 'Juan Verificado',
      municipalityId: ids.m1,
      localityId: ids.loc1,
      pollingPlace: 'I.E. El Carmen',
      pollingTable: '1',
      acceptedSupport: true,
    });
    assert.equal(v2.status, 201);

    const p1 = await leader1.req('POST', '/api/supporters', {
      documentNumber: '55500003',
      fullName: 'Luis Pendiente',
      acceptedSupport: true,
    });
    assert.equal(p1.status, 201);

    // Pending supporter cannot be marked as voted in sweep
    const badPending = await leader1.req('POST', `/api/supporters/${p1.data.supporter.id}/sweep`, { voted: true });
    assert.equal(badPending.status, 400);

    // Leader2 cannot mark Leader1 supporter
    const forbiddenLeader = await leader2.req('POST', `/api/supporters/${v1.data.supporter.id}/sweep`, { voted: true });
    assert.equal(forbiddenLeader.status, 404);

    // Global admin cannot mark sweep
    const forbiddenAdmin = await admin.req('POST', `/api/supporters/${v1.data.supporter.id}/sweep`, { voted: true });
    assert.equal(forbiddenAdmin.status, 403);

    // Leader1 marks v1 as voted
    const mark1 = await leader1.req('POST', `/api/supporters/${v1.data.supporter.id}/sweep`, { voted: true });
    assert.equal(mark1.status, 200);
    assert.equal(mark1.data.supporter.voted, true);
    assert.equal(mark1.data.supporter.votedByName, 'Líder Uno');

    // Coordinator marks v2 as voted -> 2 voted at I.E. El Carmen Mesa 1
    const mark2 = await coord1.req('POST', `/api/supporters/${v2.data.supporter.id}/sweep`, { voted: true });
    assert.equal(mark2.status, 200);
    assert.equal(mark2.data.supporter.voted, true);

    let chiefState = await chief.req('GET', '/api/state');
    assert.equal(chiefState.data.supportersSummary.verified, 2);
    assert.equal(chiefState.data.supportersSummary.voted, 2);
    assert.equal(chiefState.data.supportersSummary.pendingVote, 0);

    // Candidate undoes v1 vote -> voted drops to 1
    const undo1 = await candidate.req('POST', `/api/supporters/${v1.data.supporter.id}/sweep`, { voted: false });
    assert.equal(undo1.status, 200);
    assert.equal(undo1.data.supporter.voted, false);

    // Marking v2 retired excludes them automatically from voted count (drops to 0)
    await coord1.req('POST', `/api/supporters/${v2.data.supporter.id}/status`, { status: 'retired' });
    chiefState = await chief.req('GET', '/api/state');
    assert.equal(chiefState.data.supportersSummary.voted, 0);
    assert.equal(chiefState.data.supportersSummary.verified, 1);

    // Invalid supporter cannot be marked in sweep
    await leader1.req('POST', `/api/supporters/${v1.data.supporter.id}/status`, { status: 'invalid' });
    const badInvalid = await leader1.req('POST', `/api/supporters/${v1.data.supporter.id}/sweep`, { voted: true });
    assert.equal(badInvalid.status, 400);
  } finally {
    await env.cleanup();
  }
});
