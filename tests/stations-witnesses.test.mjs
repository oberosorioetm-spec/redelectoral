import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

async function startTestApp() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-witness-'));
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

test('#10, #29-#33 Polling stations validate tables, witnesses avoid conflicts, support attendance release, and restrict sweep to own table', async () => {
  const env = await startTestApp();
  try {
    const admin = new Client(env.baseUrl);
    await admin.login('admin', 'AdminPassword123!');

    const camp = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Unidos por Cotorra',
      candidateName: 'Ober Osorio',
      candidateDocument: '10101010',
      candidatePhone: '3001112233',
      scopeType: 'department',
      department: 'Córdoba',
    });

    const candidate = new Client(env.baseUrl);
    await candidate.login(camp.data.candidateAccount.username, camp.data.candidateAccount.temporaryPassword);
    await candidate.req('POST', '/api/change-password', { password: 'CandidatePass123!', confirmPassword: 'CandidatePass123!' });

    await candidate.req('POST', '/api/candidate/chief', {
      displayName: 'Carlos Jefe',
      username: 'carlos.jefe',
      documentNumber: '20202020',
      phone: '3002223344',
      goalTarget: 200,
      temporaryPassword: 'ChiefTempPass123!',
    });
    const chief = new Client(env.baseUrl);
    await chief.login('carlos.jefe', 'ChiefTempPass123!');
    await chief.req('POST', '/api/change-password', { password: 'ChiefRealPass123!', confirmPassword: 'ChiefRealPass123!' });

    const m1 = await chief.req('POST', '/api/territories/municipalities', { name: 'Cotorra' });
    const loc1 = await chief.req('POST', '/api/territories/localities', { municipalityId: m1.data.municipality.id, name: 'Centro', kind: 'barrio' });

    const coordRes = await chief.req('POST', '/api/team', {
      displayName: 'Coord Uno', username: 'coord.uno', role: 'coordinator',
      documentNumber: '30303031', phone: '3003331111', goalTarget: 100,
      municipalityId: m1.data.municipality.id, temporaryPassword: 'CoordUnoPass123!',
    });
    const w1Res = await chief.req('POST', '/api/team', {
      displayName: 'Testigo Uno', username: 'testigo.uno', role: 'witness',
      documentNumber: '50505051', phone: '3005551111', goalTarget: 0,
      temporaryPassword: 'TestigoUnoPass123!',
    });
    const w2Res = await chief.req('POST', '/api/team', {
      displayName: 'Testigo Dos', username: 'testigo.dos', role: 'witness',
      documentNumber: '50505052', phone: '3005552222', goalTarget: 0,
      temporaryPassword: 'TestigoDosPass123!',
    });

    const coord = new Client(env.baseUrl);
    await coord.login('coord.uno', 'CoordUnoPass123!');
    await coord.req('POST', '/api/change-password', { password: 'CoordUnoReal123!', confirmPassword: 'CoordUnoReal123!' });

    const witness1 = new Client(env.baseUrl);
    await witness1.login('testigo.uno', 'TestigoUnoPass123!');
    await witness1.req('POST', '/api/change-password', { password: 'Witness1Real123!', confirmPassword: 'Witness1Real123!' });

    const witness2 = new Client(env.baseUrl);
    await witness2.login('testigo.dos', 'TestigoDosPass123!');
    await witness2.req('POST', '/api/change-password', { password: 'Witness2Real123!', confirmPassword: 'Witness2Real123!' });

    // #10 Chief configures polling station with 3 tables
    const stRes = await chief.req('POST', '/api/polling-stations', {
      municipalityId: m1.data.municipality.id,
      name: 'I.E. El Carmen',
      tablesCount: 3,
    });
    assert.equal(stRes.status, 201);
    const stationId = stRes.data.station.id;

    // #10 Reject supporter using invalid/unconfigured table when stations exist for municipality
    const badSup = await chief.req('POST', '/api/supporters', {
      documentNumber: '66600001',
      fullName: 'Mesa Inventada',
      municipalityId: m1.data.municipality.id,
      localityId: loc1.data.locality.id,
      pollingPlace: 'I.E. El Carmen',
      pollingTable: '99',
      acceptedSupport: true,
    });
    assert.equal(badSup.status, 400);

    // Valid table supporter in Mesa 1 & another supporter in Mesa 2
    const supMesa1 = await chief.req('POST', '/api/supporters', {
      documentNumber: '66600002',
      fullName: 'Votante Mesa Uno',
      municipalityId: m1.data.municipality.id,
      localityId: loc1.data.locality.id,
      pollingPlace: 'I.E. El Carmen',
      pollingTable: '1',
      acceptedSupport: true,
    });
    assert.equal(supMesa1.status, 201);

    const supMesa2 = await chief.req('POST', '/api/supporters', {
      documentNumber: '66600003',
      fullName: 'Votante Mesa Dos',
      municipalityId: m1.data.municipality.id,
      localityId: loc1.data.locality.id,
      pollingPlace: 'I.E. El Carmen',
      pollingTable: '2',
      acceptedSupport: true,
    });
    assert.equal(supMesa2.status, 201);

    // #29 Assign witness1 to Mesa 1; reject assigning witness2 to Mesa 1 at the same time
    const assign1 = await chief.req('POST', `/api/witnesses/${w1Res.data.member.id}/assign`, {
      stationId,
      pollingTable: '1',
    });
    assert.equal(assign1.status, 200);

    const conflictAssign = await chief.req('POST', `/api/witnesses/${w2Res.data.member.id}/assign`, {
      stationId,
      pollingTable: '1',
    });
    assert.equal(conflictAssign.status, 409);

    // #32 Witness1 sees ONLY supMesa1 (NOT supMesa2)
    let w1State = await witness1.req('GET', '/api/state');
    assert.equal(w1State.data.witnessAssignment.pollingTable, '1');
    assert.equal(w1State.data.supporters.length, 1);
    assert.equal(w1State.data.supporters[0].documentNumber, '66600002');

    // #33 Witness1 can sweep Mesa 1 supporter, NOT Mesa 2 supporter
    assert.equal((await witness1.req('POST', `/api/supporters/${supMesa1.data.supporter.id}/sweep`, { voted: true })).status, 200);
    assert.equal((await witness1.req('POST', `/api/supporters/${supMesa2.data.supporter.id}/sweep`, { voted: true })).status, 404);

    // #30, #31 Coordinator confirms witness1 absent -> Mesa 1 becomes free for witness2
    const absentRes = await coord.req('POST', `/api/witnesses/${w1Res.data.member.id}/attendance`, {
      attendanceStatus: 'absent',
    });
    assert.equal(absentRes.status, 200);
    assert.equal(absentRes.data.assignment.attendanceStatus, 'absent');

    const reassign = await chief.req('POST', `/api/witnesses/${w2Res.data.member.id}/assign`, {
      stationId,
      pollingTable: '1',
    });
    assert.equal(reassign.status, 200);

    const attendRes = await coord.req('POST', `/api/witnesses/${w2Res.data.member.id}/attendance`, {
      attendanceStatus: 'attended',
    });
    assert.equal(attendRes.status, 200);
    assert.equal(attendRes.data.assignment.attendanceStatus, 'attended');
  } finally {
    await env.cleanup();
  }
});
