import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

async function startTestApp(mockFetch = null) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-supporters-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
    ...(mockFetch ? { fetchImpl: mockFetch } : {}),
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
    name: 'Unidos por Antioquia 2027',
    candidateName: 'Laura Gómez',
    candidateDocument: '10101010',
    candidatePhone: '3001112233',
    scopeType: 'department',
    department: 'Antioquia',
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

  const m1 = await chief.req('POST', '/api/territories/municipalities', { name: 'Medellín' });
  const m2 = await chief.req('POST', '/api/territories/municipalities', { name: 'Envigado' });
  const loc1 = await chief.req('POST', '/api/territories/localities', { municipalityId: m1.data.municipality.id, name: 'El Poblado', kind: 'barrio' });
  const loc2 = await chief.req('POST', '/api/territories/localities', { municipalityId: m2.data.municipality.id, name: 'Zúñiga', kind: 'barrio' });

  const c1 = await chief.req('POST', '/api/team', {
    displayName: 'Coord Uno', username: 'coord.uno', role: 'coordinator',
    documentNumber: '30303031', phone: '3003331111', goalTarget: 100,
    municipalityId: m1.data.municipality.id, temporaryPassword: 'CoordUnoPass123!',
  });
  const c2 = await chief.req('POST', '/api/team', {
    displayName: 'Coord Dos', username: 'coord.dos', role: 'coordinator',
    documentNumber: '30303032', phone: '3003332222', goalTarget: 100,
    municipalityId: m2.data.municipality.id, temporaryPassword: 'CoordDosPass123!',
  });

  const l1 = await chief.req('POST', '/api/team', {
    displayName: 'Líder Uno', username: 'lider.uno', role: 'leader',
    documentNumber: '40404041', phone: '3004441111', goalTarget: 50,
    coordinatorId: c1.data.member.id, temporaryPassword: 'LiderUnoPass123!',
  });
  const l2 = await chief.req('POST', '/api/team', {
    displayName: 'Líder Dos', username: 'lider.dos', role: 'leader',
    documentNumber: '40404042', phone: '3004442222', goalTarget: 50,
    coordinatorId: c2.data.member.id, temporaryPassword: 'LiderDosPass123!',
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

  return {
    admin, candidate, chief, coord1, leader1, leader2,
    ids: {
      m1: m1.data.municipality.id, m2: m2.data.municipality.id,
      loc1: loc1.data.locality.id, loc2: loc2.data.locality.id,
      l1: l1.data.member.id, l2: l2.data.member.id,
    },
  };
}

test('#12, #13, #18 Supporters require acceptance, block duplicate documents, and isolate role scopes', async () => {
  const env = await startTestApp();
  try {
    const { admin, candidate, chief, coord1, leader1, leader2, ids } = await setupHierarchy(env.baseUrl);

    // #12 Cannot create without acceptance confirmation
    const noAccept = await leader1.req('POST', '/api/supporters', {
      documentNumber: '1020304050',
      fullName: 'Juan Pérez',
      acceptedSupport: false,
    });
    assert.equal(noAccept.status, 400);

    // #13 Minimal creation with acceptance saves as pending and stores who accepted + timestamp
    const createdMin = await leader1.req('POST', '/api/supporters', {
      documentNumber: '1020304050',
      fullName: 'Juan Pérez',
      acceptedSupport: true,
    });
    assert.equal(createdMin.status, 201);
    assert.equal(createdMin.data.supporter.status, 'pending');
    assert.equal(createdMin.data.supporter.acceptedByName, 'Líder Uno');
    assert.ok(createdMin.data.supporter.acceptedAt);
    assert.equal(createdMin.data.supporter.assignedLeaderId, ids.l1);

    // #18 Duplicate document in campaign is rejected (even with dots/spaces or from another leader)
    const dup = await leader2.req('POST', '/api/supporters', {
      documentNumber: '10.203.040-50',
      fullName: 'Juan Repetido',
      acceptedSupport: true,
    });
    assert.equal(dup.status, 409);

    // #11 Global admin cannot view or create supporters
    assert.equal((await admin.req('GET', '/api/supporters')).status, 403);
    assert.equal((await admin.req('POST', '/api/supporters', { documentNumber: '999', fullName: 'X', acceptedSupport: true })).status, 403);

    // Leader 2 creates their own supporter
    const l2Sup = await leader2.req('POST', '/api/supporters', {
      documentNumber: '555666777',
      fullName: 'María López',
      phone: '3009998877',
      municipalityId: ids.m2,
      localityId: ids.loc2,
      pollingPlace: 'Colegio Zúñiga',
      pollingTable: '12',
      acceptedSupport: true,
    });
    assert.equal(l2Sup.status, 201);
    assert.equal(l2Sup.data.supporter.status, 'verified');

    // Leader 1 sees only their 1 supporter; Coord 1 sees only Leader 1's; Candidate/Chief see both
    assert.equal((await leader1.req('GET', '/api/supporters')).data.supporters.length, 1);
    assert.equal((await coord1.req('GET', '/api/supporters')).data.supporters.length, 1);
    assert.equal((await candidate.req('GET', '/api/supporters')).data.supporters.length, 2);
    assert.equal((await chief.req('GET', '/api/supporters')).data.supporters.length, 2);

    // Leader 1 and Coord 1 cannot edit Leader 2's supporter
    assert.equal((await leader1.req('PATCH', `/api/supporters/${l2Sup.data.supporter.id}`, { phone: '3111111111' })).status, 404);
    assert.equal((await coord1.req('PATCH', `/api/supporters/${l2Sup.data.supporter.id}`, { phone: '3111111111' })).status, 404);
  } finally {
    await env.cleanup();
  }
});

test('#15, #16, #17, #19-#22 API lookup handles single vs ambiguous results, manual edit, invalid/retired states, and reactivation', async () => {
  const mockFetch = async (url) => {
    const doc = new URL(url).searchParams.get('documento');
    if (doc === '11111111') {
      return new Response(JSON.stringify({
        nombre: 'Sofía Vargas',
        municipio: 'Medellín',
        puesto: 'INEM José Félix de Restrepo',
        mesa: '18',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (doc === '22222222') {
      return new Response(JSON.stringify([
        { puesto: 'Puesto A', mesa: '1' },
        { puesto: 'Puesto B', mesa: '2' },
      ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  };

  const env = await startTestApp(mockFetch);
  try {
    const { admin, candidate, chief, coord1, leader1, ids } = await setupHierarchy(env.baseUrl);

    // Configure electoral API from global_admin
    assert.equal((await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://api.electoral.example/consulta',
      httpMethod: 'GET',
      docParam: 'documento',
      authType: 'none',
    })).status, 200);

    // #15 Unique lookup returns pollingPlace & pollingTable for confirmation and logs API usage
    const uniqueLookup = await leader1.req('POST', '/api/supporters/lookup', { documentNumber: '11111111' });
    assert.equal(uniqueLookup.status, 200);
    assert.equal(uniqueLookup.data.status, 'found');
    assert.equal(uniqueLookup.data.candidateResult.pollingPlace, 'INEM José Félix de Restrepo');
    assert.equal(uniqueLookup.data.candidateResult.pollingTable, '18');

    // #15 Ambiguous array >1 returns status 'ambiguous' and no candidateResult
    const ambigLookup = await leader1.req('POST', '/api/supporters/lookup', { documentNumber: '22222222' });
    assert.equal(ambigLookup.status, 200);
    assert.equal(ambigLookup.data.status, 'ambiguous');
    assert.equal(ambigLookup.data.candidateResult, null);

    // Admin global sees API usage count from leader1 without exposing supporter data
    const adminState = await admin.req('GET', '/api/state');
    assert.equal(adminState.data.apiUsage.totalQueries, 2);
    assert.equal(adminState.data.apiUsage.byUser[0].username, 'lider.uno');
    assert.equal(adminState.data.apiUsage.byUser[0].queryCount, 2);

    // Save pending supporter first (#16), then complete manually via PATCH (#16, #19)
    const pendingRes = await leader1.req('POST', '/api/supporters', {
      documentNumber: '33333333',
      fullName: 'Pedro Manual',
      acceptedSupport: true,
    });
    assert.equal(pendingRes.data.supporter.status, 'pending');
    const supId = pendingRes.data.supporter.id;

    const updatedRes = await leader1.req('PATCH', `/api/supporters/${supId}`, {
      phone: '3120001122',
      municipalityId: ids.m1,
      localityId: ids.loc1,
      pollingPlace: 'Colegio El Poblado',
      pollingTable: '5',
    });
    assert.equal(updatedRes.status, 200);
    assert.equal(updatedRes.data.supporter.status, 'verified');

    // #20 Mark invalid by leader -> stops counting as eligible
    const invalidRes = await leader1.req('POST', `/api/supporters/${supId}/status`, { status: 'invalid' });
    assert.equal(invalidRes.status, 200);
    assert.equal(invalidRes.data.supporter.status, 'invalid');
    let summary = (await candidate.req('GET', '/api/supporters')).data.summary;
    assert.equal(summary.eligible, 0);
    assert.equal(summary.invalid, 1);

    // Leader/Coord can re-verify invalid -> counts again
    const reverify = await coord1.req('POST', `/api/supporters/${supId}/status`, { status: 'verified' });
    assert.equal(reverify.status, 200);
    assert.equal((await candidate.req('GET', '/api/supporters')).data.summary.eligible, 1);

    // #21 Retire keeps record in list but excludes from eligible goals
    const retireRes = await chief.req('POST', `/api/supporters/${supId}/status`, { status: 'retired' });
    assert.equal(retireRes.status, 200);
    assert.equal(retireRes.data.supporter.status, 'retired');
    summary = (await candidate.req('GET', '/api/supporters')).data.summary;
    assert.equal(summary.eligible, 0);
    assert.equal(summary.retired, 1);
    assert.equal(summary.total, 1);

    // #22 ONLY supervising coordinator can reactivate a retired supporter (leader/chief/candidate get 403)
    assert.equal((await leader1.req('POST', `/api/supporters/${supId}/status`, { status: 'verified' })).status, 403);
    assert.equal((await chief.req('POST', `/api/supporters/${supId}/status`, { status: 'verified' })).status, 403);
    assert.equal((await candidate.req('POST', `/api/supporters/${supId}/status`, { status: 'verified' })).status, 403);

    const reactivated = await coord1.req('POST', `/api/supporters/${supId}/status`, { status: 'verified' });
    assert.equal(reactivated.status, 200);
    assert.equal(reactivated.data.supporter.status, 'verified');
    assert.equal((await candidate.req('GET', '/api/supporters')).data.summary.eligible, 1);
  } finally {
    await env.cleanup();
  }
});
