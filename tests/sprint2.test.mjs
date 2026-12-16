import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp, makePasswordHash } from '../lib/app.mjs';

async function startTestApp(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-'));
  const dbPath = join(dir, 'campaign.sqlite');
  if (opts.seedLegacyDb) opts.seedLegacyDb(dbPath);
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
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf) headers['X-CSRF-Token'] = this.csrf;
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data.csrf) this.csrf = data.csrf;
    return { status: res.status, data };
  }

  async login(username, password) {
    const res = await this.req('POST', '/api/login', { username, password });
    return res;
  }
}

async function setupDepartmentCampaign(baseUrl) {
  const admin = new Client(baseUrl);
  assert.equal((await admin.login('admin', 'AdminPassword123!')).status, 200);
  assert.equal((await admin.req('POST', '/api/admin/candidate', {
    displayName: 'Laura Gómez',
    username: 'laura.cand',
    temporaryPassword: 'TempPassword123!',
  })).status, 201);

  const candidate = new Client(baseUrl);
  assert.equal((await candidate.login('laura.cand', 'TempPassword123!')).status, 200);
  assert.equal((await candidate.req('POST', '/api/change-password', {
    password: 'CandidatePass123!',
    confirmPassword: 'CandidatePass123!',
  })).status, 200);
  assert.equal((await candidate.req('POST', '/api/campaign', {
    name: 'Unidos por Antioquia',
    scopeType: 'department',
    department: 'Antioquia',
  })).status, 201);
  assert.equal((await candidate.req('POST', '/api/candidate/chief', {
    displayName: 'Carlos Ruiz',
    username: 'carlos.jefe',
    temporaryPassword: 'ChiefTempPass123!',
  })).status, 201);

  const chief = new Client(baseUrl);
  assert.equal((await chief.login('carlos.jefe', 'ChiefTempPass123!')).status, 200);
  assert.equal((await chief.req('POST', '/api/change-password', {
    password: 'ChiefRealPass123!',
    confirmPassword: 'ChiefRealPass123!',
  })).status, 200);

  return { admin, candidate, chief };
}

test('#4 Login, username uniqueness, and temporary password invalidation after change', async () => {
  const env = await startTestApp();
  try {
    const { candidate, chief } = await setupDepartmentCampaign(env.baseUrl);

    // Old temporary password must no longer work after change
    const oldLogin = new Client(env.baseUrl);
    assert.equal((await oldLogin.login('carlos.jefe', 'ChiefTempPass123!')).status, 401);

    // New password works
    const newLogin = new Client(env.baseUrl);
    assert.equal((await newLogin.login('carlos.jefe', 'ChiefRealPass123!')).status, 200);

    // Creating a team member with duplicate username (case-insensitive) is rejected
    const dup = await chief.req('POST', '/api/team', {
      displayName: 'Duplicado',
      username: 'LAURA.CAND',
      role: 'coordinator',
      temporaryPassword: 'CoordTempPass123!',
    });
    assert.equal(dup.status, 409);

    // Create a coordinator with temp password; blocked from API until password changed
    const created = await candidate.req('POST', '/api/team', {
      displayName: 'Marta Pérez',
      username: 'marta.coord',
      role: 'coordinator',
      temporaryPassword: 'CoordTempPass123!',
    });
    assert.equal(created.status, 201);

    const coord = new Client(env.baseUrl);
    const loginRes = await coord.login('marta.coord', 'CoordTempPass123!');
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.user.mustChangePassword, true);

    // Must change password before accessing protected endpoints
    const blockedAction = await coord.req('POST', '/api/team', {
      displayName: 'Otro',
      username: 'otro.user',
      role: 'leader',
      temporaryPassword: 'LeaderTempPass123!',
    });
    assert.equal(blockedAction.status, 428);
  } finally {
    await env.cleanup();
  }
});

test('#5 Team accounts: create, edit, block/unblock, reset password by chief', async () => {
  const env = await startTestApp();
  try {
    const { admin, candidate, chief } = await setupDepartmentCampaign(env.baseUrl);

    // Global admin receives systemOverview (accounts & structural counts) without team edit privileges
    const adminState = await admin.req('GET', '/api/state');
    assert.ok(adminState.data.systemOverview);
    assert.equal(adminState.data.systemOverview.counts.totalUsers, 3);
    assert.equal(adminState.data.systemOverview.accounts.some((a) => a.username === 'carlos.jefe'), true);

    // Global admin cannot create team accounts
    const adminAttempt = await admin.req('POST', '/api/team', {
      displayName: 'No Permitido',
      username: 'nope.user',
      role: 'coordinator',
      temporaryPassword: 'TempPassword123!',
    });
    assert.equal(adminAttempt.status, 403);

    // Chief creates coordinator, leader, and witness
    const cRes = await chief.req('POST', '/api/team', {
      displayName: 'Sofía Castro',
      username: 'sofia.coord',
      role: 'coordinator',
      temporaryPassword: 'SofiaTempPass123!',
    });
    assert.equal(cRes.status, 201);
    const coordId = cRes.data.member.id;

    const lRes = await candidate.req('POST', '/api/team', {
      displayName: 'Diego Torres',
      username: 'diego.lider',
      role: 'leader',
      coordinatorId: coordId,
      temporaryPassword: 'DiegoTempPass123!',
    });
    assert.equal(lRes.status, 201);
    const leaderId = lRes.data.member.id;

    const wRes = await chief.req('POST', '/api/team', {
      displayName: 'Ana Mesa',
      username: 'ana.testigo',
      role: 'witness',
      temporaryPassword: 'AnaTempPass123!',
    });
    assert.equal(wRes.status, 201);

    // Edit team member name and username
    const editRes = await candidate.req('PATCH', `/api/team/${leaderId}`, {
      displayName: 'Diego A. Torres',
      username: 'diego.torres',
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.member.displayName, 'Diego A. Torres');
    assert.equal(editRes.data.member.username, 'diego.torres');

    // Leader logs in and changes password
    const leader = new Client(env.baseUrl);
    assert.equal((await leader.login('diego.torres', 'DiegoTempPass123!')).status, 200);
    assert.equal((await leader.req('POST', '/api/change-password', {
      password: 'DiegoRealPass123!',
      confirmPassword: 'DiegoRealPass123!',
    })).status, 200);

    // Chief blocks leader -> active session is invalidated and login fails
    const blockRes = await chief.req('POST', `/api/team/${leaderId}/block`, { blocked: true });
    assert.equal(blockRes.status, 200);
    assert.equal(blockRes.data.member.blocked, true);

    const stateWhileBlocked = await leader.req('GET', '/api/state');
    assert.equal(stateWhileBlocked.data.user, null);

    const blockedLogin = new Client(env.baseUrl);
    const blockedAttempt = await blockedLogin.login('diego.torres', 'DiegoRealPass123!');
    assert.equal(blockedAttempt.status, 401);
    assert.equal(blockedAttempt.data.suspended?.scope, 'account');
    assert.equal(blockedAttempt.data.suspended?.byName, 'Carlos Ruiz');
    assert.equal(blockedAttempt.data.suspended?.byRole, 'Jefe de campaña');
    assert.match(blockedAttempt.data.error, /Carlos Ruiz/);

    // Wrong password while suspended must NOT leak suspension details
    const wrongPassWhileBlocked = await blockedLogin.login('diego.torres', 'WrongPassword999!');
    assert.equal(wrongPassWhileBlocked.status, 401);
    assert.equal(wrongPassWhileBlocked.data.suspended, undefined);

    // Unblock and reset password by chief
    assert.equal((await chief.req('POST', `/api/team/${leaderId}/block`, { blocked: false })).status, 200);
    // Candidate suspends leader -> reports candidate as suspended-by actor, then reactivates
    assert.equal((await candidate.req('POST', `/api/team/${leaderId}/block`, { blocked: true })).status, 200);
    const blockedByCand = await blockedLogin.login('diego.torres', 'DiegoRealPass123!');
    assert.equal(blockedByCand.status, 401);
    assert.equal(blockedByCand.data.suspended?.byName, 'Laura Gómez');
    assert.equal(blockedByCand.data.suspended?.byRole, 'Candidato');
    assert.equal((await candidate.req('POST', `/api/team/${leaderId}/block`, { blocked: false })).status, 200);
    const resetRes = await chief.req('POST', `/api/team/${leaderId}/reset-password`, {
      temporaryPassword: 'DiegoResetPass123!',
    });
    assert.equal(resetRes.status, 200);

    // Old password fails, reset temporary password logs in with mustChangePassword = true
    assert.equal((await blockedLogin.login('diego.torres', 'DiegoRealPass123!')).status, 401);
    const afterReset = await blockedLogin.login('diego.torres', 'DiegoResetPass123!');
    assert.equal(afterReset.status, 200);
    assert.equal(afterReset.data.user.mustChangePassword, true);

    // Delete witness by chief, and delete coordinator then chief by candidate
    const stateBeforeDelete = await candidate.req('GET', '/api/state');
    const witnessId = stateBeforeDelete.data.team.find((m) => m.role === 'witness')?.id;
    const chiefId = stateBeforeDelete.data.chief?.id;
    assert.ok(witnessId);
    assert.ok(chiefId);

    // Chief cannot delete the candidate or themselves via /api/team/:id
    const chiefDeleteChief = await chief.req('DELETE', `/api/team/${chiefId}`);
    assert.equal(chiefDeleteChief.status, 404);

    // Chief can delete witness
    const delWitness = await chief.req('DELETE', `/api/team/${witnessId}`);
    assert.equal(delWitness.status, 200);

    // Candidate can delete leader and chief; deleted member's active session is invalidated
    const delLeader = await candidate.req('DELETE', `/api/team/${leaderId}`);
    assert.equal(delLeader.status, 200);
    assert.equal((await blockedLogin.req('GET', '/api/state')).data.user, null);

    const delChief = await candidate.req('DELETE', `/api/team/${chiefId}`);
    assert.equal(delChief.status, 200);

    const stateAfterDelete = await candidate.req('GET', '/api/state');
    assert.equal(stateAfterDelete.data.chief, null);
    assert.equal(stateAfterDelete.data.team.some((m) => m.id === witnessId || m.id === leaderId), false);
  } finally {
    await env.cleanup();
  }
});

test('#6, #7, #8 Territories, coordinator municipality assignment, and leader locality validation', async () => {
  const env = await startTestApp();
  try {
    const { candidate, chief } = await setupDepartmentCampaign(env.baseUrl);

    // #6 Register municipalities and localities (barrios & veredas)
    const m1 = await chief.req('POST', '/api/territories/municipalities', { name: 'Medellín' });
    assert.equal(m1.status, 201);
    const m2 = await candidate.req('POST', '/api/territories/municipalities', { name: 'Envigado' });
    assert.equal(m2.status, 201);

    // Duplicate municipality rejected
    const mDup = await chief.req('POST', '/api/territories/municipalities', { name: 'medellín' });
    assert.equal(mDup.status, 409);

    const loc1 = await chief.req('POST', '/api/territories/localities', {
      municipalityId: m1.data.municipality.id,
      name: 'El Poblado',
      kind: 'barrio',
    });
    assert.equal(loc1.status, 201);

    const loc2 = await chief.req('POST', '/api/territories/localities', {
      municipalityId: m1.data.municipality.id,
      name: 'Santa Elena',
      kind: 'vereda',
    });
    assert.equal(loc2.status, 201);

    const locOtherMuni = await chief.req('POST', '/api/territories/localities', {
      municipalityId: m2.data.municipality.id,
      name: 'La Magnolia',
      kind: 'barrio',
    });
    assert.equal(locOtherMuni.status, 201);

    // Create two coordinators and one leader under coord1
    const c1Res = await chief.req('POST', '/api/team', {
      displayName: 'Coord Uno',
      username: 'coord.uno',
      role: 'coordinator',
      temporaryPassword: 'CoordUnoPass123!',
    });
    const c2Res = await chief.req('POST', '/api/team', {
      displayName: 'Coord Dos',
      username: 'coord.dos',
      role: 'coordinator',
      temporaryPassword: 'CoordDosPass123!',
    });
    const coord1Id = c1Res.data.member.id;
    const coord2Id = c2Res.data.member.id;

    const l1Res = await chief.req('POST', '/api/team', {
      displayName: 'Líder Uno',
      username: 'lider.uno',
      role: 'leader',
      coordinatorId: coord1Id,
      temporaryPassword: 'LiderUnoPass123!',
    });
    const leader1Id = l1Res.data.member.id;

    // #7 Chief assigns municipality to coord1
    const assignM1 = await chief.req('PUT', `/api/coordinators/${coord1Id}/municipality`, {
      municipalityId: m1.data.municipality.id,
    });
    assert.equal(assignM1.status, 200);

    // Coordinator 1 logs in and sees their assigned municipality
    const coord1 = new Client(env.baseUrl);
    await coord1.login('coord.uno', 'CoordUnoPass123!');
    await coord1.req('POST', '/api/change-password', { password: 'CoordUnoReal123!', confirmPassword: 'CoordUnoReal123!' });
    const c1State = await coord1.req('GET', '/api/state');
    assert.equal(c1State.data.assignedMunicipality.id, m1.data.municipality.id);
    assert.equal(c1State.data.assignedMunicipality.name, 'Medellín');

    // #8 Coordinator 1 assigns valid localities (in Medellín) to leader1
    const validAssign = await coord1.req('PUT', `/api/leaders/${leader1Id}/localities`, {
      localityIds: [loc1.data.locality.id, loc2.data.locality.id],
    });
    assert.equal(validAssign.status, 200);
    assert.equal(validAssign.data.localities.length, 2);

    // #8 Coordinator 1 tries to assign a locality from Envigado -> MUST FAIL (400)
    const invalidAssign = await coord1.req('PUT', `/api/leaders/${leader1Id}/localities`, {
      localityIds: [locOtherMuni.data.locality.id],
    });
    assert.equal(invalidAssign.status, 400);

    // #8 Candidate also cannot assign a locality outside the leader's coordinator's municipality
    const candInvalidAssign = await candidate.req('PUT', `/api/leaders/${leader1Id}/localities`, {
      localityIds: [locOtherMuni.data.locality.id],
    });
    assert.equal(candInvalidAssign.status, 400);

    // #8 Coordinator 2 cannot assign localities to Coordinator 1's leader (403)
    const coord2 = new Client(env.baseUrl);
    await coord2.login('coord.dos', 'CoordDosPass123!');
    await coord2.req('POST', '/api/change-password', { password: 'CoordDosReal123!', confirmPassword: 'CoordDosReal123!' });
    const wrongCoordAssign = await coord2.req('PUT', `/api/leaders/${leader1Id}/localities`, {
      localityIds: [loc1.data.locality.id],
    });
    assert.equal(wrongCoordAssign.status, 403);

    // Leader logs in and sees assigned localities
    const leader1 = new Client(env.baseUrl);
    await leader1.login('lider.uno', 'LiderUnoPass123!');
    await leader1.req('POST', '/api/change-password', { password: 'LiderUnoReal123!', confirmPassword: 'LiderUnoReal123!' });
    const l1State = await leader1.req('GET', '/api/state');
    assert.equal(l1State.data.assignedLocalities.length, 2);
    assert.equal(l1State.data.supervisor.username, 'coord.uno');

    // #7 Candidate can change coordinator's municipality AND assign multiple municipalities in department campaigns
    const candReassign = await candidate.req('PUT', `/api/coordinators/${coord2Id}/municipality`, {
      municipalityIds: [m1.data.municipality.id, m2.data.municipality.id],
    });
    assert.equal(candReassign.status, 200);
    assert.deepEqual(
      [...candReassign.data.member.municipalityIds].sort((a, b) => a - b),
      [m1.data.municipality.id, m2.data.municipality.id].sort((a, b) => a - b),
    );
    assert.equal(candReassign.data.member.assignedMunicipalities.length, 2);

    const c2State = await coord2.req('GET', '/api/state');
    assert.equal(c2State.data.assignedMunicipalities.length, 2);
    assert.equal(c2State.data.localities.some((l) => l.id === loc1.data.locality.id), true);
    assert.equal(c2State.data.localities.some((l) => l.id === locOtherMuni.data.locality.id), true);

    // Leader under multi-municipality coordinator can receive localities from both municipalities
    const l2Res = await candidate.req('POST', '/api/team', {
      displayName: 'Líder Multi',
      username: 'lider.multi',
      role: 'leader',
      coordinatorId: coord2Id,
      temporaryPassword: 'LiderMultiPass123!',
    });
    assert.equal(l2Res.status, 201);
    const multiLocAssign = await coord2.req('PUT', `/api/leaders/${l2Res.data.member.id}/localities`, {
      localityIds: [loc1.data.locality.id, locOtherMuni.data.locality.id],
    });
    assert.equal(multiLocAssign.status, 200);
    assert.equal(multiLocAssign.data.localities.length, 2);
  } finally {
    await env.cleanup();
  }
});

test('#6 Municipality-scoped campaign auto-registers its single municipality and blocks adding others', async () => {
  const env = await startTestApp();
  try {
    const admin = new Client(env.baseUrl);
    await admin.login('admin', 'AdminPassword123!');
    await admin.req('POST', '/api/admin/candidate', {
      displayName: 'Pedro Díaz',
      username: 'pedro.cand',
      temporaryPassword: 'TempPassword123!',
    });
    const candidate = new Client(env.baseUrl);
    await candidate.login('pedro.cand', 'TempPassword123!');
    await candidate.req('POST', '/api/change-password', { password: 'PedroRealPass123!', confirmPassword: 'PedroRealPass123!' });
    await candidate.req('POST', '/api/campaign', {
      name: 'Rionegro Avanza',
      scopeType: 'municipality',
      department: 'Antioquia',
      municipality: 'Rionegro',
    });

    const stateRes = await candidate.req('GET', '/api/state');
    assert.equal(stateRes.data.territories.municipalities.length, 1);
    assert.equal(stateRes.data.territories.municipalities[0].name, 'Rionegro');

    // Adding a second municipality is rejected for municipality-scoped campaigns
    const extraMuni = await candidate.req('POST', '/api/territories/municipalities', { name: 'Marinilla' });
    assert.equal(extraMuni.status, 400);

    // Coordinator created in municipality campaign is linked to that campaign's municipality and cannot be assigned multiple municipalities
    const rionegroMuniId = stateRes.data.territories.municipalities[0].id;
    const muniCoord = await candidate.req('POST', '/api/team', {
      displayName: 'Coord Rionegro',
      username: 'coord.rionegro',
      role: 'coordinator',
      temporaryPassword: 'CoordRionegro123!',
    });
    assert.equal(muniCoord.status, 201);
    assert.equal(muniCoord.data.member.municipalityId, rionegroMuniId);

    const multiAssignReject = await candidate.req('PUT', `/api/coordinators/${muniCoord.data.member.id}/municipality`, {
      municipalityIds: [rionegroMuniId, rionegroMuniId + 99],
    });
    assert.equal(multiAssignReject.status, 400);
  } finally {
    await env.cleanup();
  }
});

test('Migrates legacy Sprint 1 database seamlessly without data loss', async () => {
  const env = await startTestApp({
    seedLegacyDb: (dbPath) => {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE users (
          id INTEGER PRIMARY KEY,
          display_name TEXT NOT NULL,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          role TEXT NOT NULL CHECK (role IN ('global_admin', 'candidate', 'chief')),
          password_hash TEXT NOT NULL,
          blocked INTEGER NOT NULL DEFAULT 0,
          must_change_password INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE campaigns (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          name TEXT NOT NULL,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('department', 'municipality')),
          department TEXT NOT NULL,
          municipality TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE sessions (
          token_hash TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          csrf_token TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
      `);
      legacy.prepare('INSERT INTO users (display_name, username, role, password_hash) VALUES (?, ?, ?, ?)')
        .run('Admin global', 'admin', 'global_admin', makePasswordHash('AdminPassword123!'));
      legacy.prepare('INSERT INTO users (display_name, username, role, password_hash) VALUES (?, ?, ?, ?)')
        .run('Cand Legacy', 'cand.legacy', 'candidate', makePasswordHash('CandLegacy123!'));
      legacy.prepare('INSERT INTO campaigns (id, name, scope_type, department, municipality) VALUES (1, ?, ?, ?, ?)')
        .run('Campaña Legacy', 'municipality', 'Caldas', 'Manizales');
      legacy.close();
    },
  });
  try {
    const cand = new Client(env.baseUrl);
    assert.equal((await cand.login('cand.legacy', 'CandLegacy123!')).status, 200);
    const st = await cand.req('GET', '/api/state');
    assert.equal(st.data.campaign.name, 'Campaña Legacy');
    assert.equal(st.data.territories.municipalities[0].name, 'Manizales');
    // Can create a coordinator on migrated DB
    const cRes = await cand.req('POST', '/api/team', {
      displayName: 'Nuevo Coord',
      username: 'nuevo.coord',
      role: 'coordinator',
      temporaryPassword: 'CoordTempPass123!',
    });
    assert.equal(cRes.status, 201);
  } finally {
    await env.cleanup();
  }
});
