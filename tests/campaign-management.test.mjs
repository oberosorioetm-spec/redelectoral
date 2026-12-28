import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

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
}

async function startEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-campaigns-'));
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
    app,
    baseUrl: `http://127.0.0.1:${port}`,
    cleanup: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Global admin lists, creates with auto-candidate, edits, manages per-campaign users, suspends, and deletes campaigns', async () => {
  const env = await startEnv();
  try {
    const admin = new Client(env.baseUrl);
    assert.equal((await admin.req('POST', '/api/login', { username: 'admin', password: 'AdminPassword123!' })).status, 200);
    assert.equal((await admin.req('GET', '/api/state')).data.campaigns.length, 0);

    // Admin creates two campaigns directly -> auto-creates unique candidate credentials per campaign
    const created1 = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Frente Antioquia 2027',
      candidateName: 'María Gómez',
      candidateDocument: '1020304050',
      candidatePhone: '3001234567',
      scopeType: 'department',
      department: 'Antioquia',
    });
    assert.equal(created1.status, 201);
    assert.equal(created1.data.campaigns.length, 1);
    assert.equal(created1.data.campaign.candidate_name, 'María Gómez');
    assert.equal(created1.data.campaign.candidate_document, '1020304050');
    assert.equal(created1.data.campaign.candidate_phone, '3001234567');
    assert.ok(created1.data.candidateAccount.username);
    assert.ok(created1.data.candidateAccount.temporaryPassword.length >= 12);
    assert.equal(created1.data.candidateAccount.campaignId, created1.data.campaign.id);

    // Candidate logs in with auto-generated credentials and changes password
    const candidate = new Client(env.baseUrl);
    assert.equal((await candidate.req('POST', '/api/login', {
      username: created1.data.candidateAccount.username,
      password: created1.data.candidateAccount.temporaryPassword,
    })).status, 200);
    assert.equal((await candidate.req('POST', '/api/change-password', { password: 'CandidatePass123!', confirmPassword: 'CandidatePass123!' })).status, 200);

    const created2 = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Unidos Medellín',
      candidateName: 'Carlos Ruiz',
      candidateDocument: '987654321',
      candidatePhone: '3109876543',
      scopeType: 'municipality',
      department: 'Antioquia',
      municipality: 'Medellín',
    });
    assert.equal(created2.status, 201);
    assert.equal(created2.data.campaigns.length, 2);
    assert.equal(created2.data.candidateAccount.campaignId, created2.data.campaign.id);

    // Admin creates a chief and a coordinator linked to campaign 1
    const id1 = created1.data.campaign.id;
    const chiefAdded = await admin.req('POST', `/api/admin/campaigns/${id1}/users`, {
      displayName: 'Jorge Jefe',
      role: 'chief',
    });
    assert.equal(chiefAdded.status, 201);
    assert.equal(chiefAdded.data.member.campaignId, id1);
    assert.ok(chiefAdded.data.temporaryPassword.length >= 12);

    const coordAdded = await admin.req('POST', `/api/admin/campaigns/${id1}/users`, {
      displayName: 'Ana Coord',
      role: 'coordinator',
    });
    assert.equal(coordAdded.status, 201);
    assert.equal(coordAdded.data.member.campaignId, id1);

    // Overview links users to campaign 1 cleanly, without attaching global_admin to any campaign
    const adminState = await admin.req('GET', '/api/state');
    assert.equal(adminState.data.campaign, null);
    const camp1Users = adminState.data.systemOverview.accounts.filter((a) => a.campaignId === id1);
    assert.equal(camp1Users.length, 3); // candidate + chief + coordinator

    // Admin can block/reset password for campaign users
    assert.equal((await admin.req('POST', `/api/admin/users/${coordAdded.data.member.id}/block`, { blocked: true })).status, 200);
    const resetRes = await admin.req('POST', `/api/admin/users/${coordAdded.data.member.id}/reset-password`, {});
    assert.equal(resetRes.status, 200);
    assert.ok(resetRes.data.temporaryPassword.length >= 12);

    // Non-admin cannot touch admin campaign routes
    const candidateCreate = await candidate.req('POST', '/api/admin/campaigns', {
      name: 'Hack',
      candidateName: 'Test',
      candidateDocument: '123456',
      candidatePhone: '3000000000',
      scopeType: 'department',
      department: 'Cundinamarca',
    });
    assert.equal(candidateCreate.status, 403);

    // Edit first campaign
    const edited = await admin.req('PATCH', `/api/admin/campaigns/${id1}`, {
      name: 'Frente Envigado 2027',
      candidateName: 'María Gómez Torres',
      candidateDocument: '1020304050',
      candidatePhone: '3015556677',
      scopeType: 'municipality',
      department: 'Antioquia',
      municipality: 'Envigado',
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.campaign.name, 'Frente Envigado 2027');
    assert.equal(edited.data.campaign.candidate_name, 'María Gómez Torres');
    assert.equal(edited.data.campaign.candidate_phone, '3015556677');
    assert.equal(edited.data.campaign.municipality, 'Envigado');

    // Suspend first campaign -> non-admin login blocked while suspended
    const suspended = await admin.req('POST', `/api/admin/campaigns/${id1}/suspend`, { suspended: true });
    assert.equal(suspended.status, 200);
    assert.equal(suspended.data.campaign.status, 'suspended');

    const candidateBlockedLogin = new Client(env.baseUrl);
    const blockedAttempt = await candidateBlockedLogin.req('POST', '/api/login', {
      username: created1.data.candidateAccount.username,
      password: 'CandidatePass123!',
    });
    assert.equal(blockedAttempt.status, 403);
    assert.equal(blockedAttempt.data.suspended?.scope, 'campaign');
    assert.equal(blockedAttempt.data.suspended?.byName, 'Admin global');
    assert.match(blockedAttempt.data.error, /Admin global/);

    // Reactivate first campaign -> candidate can log in again and create chief/team with doc, phone, goal and auto credentials
    const reactivated = await admin.req('POST', `/api/admin/campaigns/${id1}/suspend`, { suspended: false });
    assert.equal(reactivated.status, 200);
    assert.equal(reactivated.data.campaign.status, 'active');

    assert.equal((await candidateBlockedLogin.req('POST', '/api/login', {
      username: created1.data.candidateAccount.username,
      password: 'CandidatePass123!',
    })).status, 200);

    // Candidate creates coordinator on campaign 1 without supplying username/password -> auto-generated & profile visible
    const camp3 = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Cotorra',
      candidateName: 'Ober Osorio',
      candidateDocument: '78901234',
      candidatePhone: '3004445566',
      scopeType: 'municipality',
      department: 'Córdoba',
      municipality: 'Cotorra',
    });
    assert.equal(camp3.status, 201);
    const cand3 = new Client(env.baseUrl);
    assert.equal((await cand3.req('POST', '/api/login', {
      username: camp3.data.candidateAccount.username,
      password: camp3.data.candidateAccount.temporaryPassword,
    })).status, 200);
    assert.equal((await cand3.req('POST', '/api/change-password', { password: 'OberRealPass123!', confirmPassword: 'OberRealPass123!' })).status, 200);

    const autoChief = await cand3.req('POST', '/api/candidate/chief', {
      displayName: 'Luisa Jefe',
      documentNumber: '45678912',
      phone: '3112223344',
      goalTarget: 150,
    });
    assert.equal(autoChief.status, 201);
    assert.ok(autoChief.data.chief.username);
    assert.ok(autoChief.data.temporaryPassword.length >= 12);
    assert.equal(autoChief.data.chief.documentNumber, '45678912');
    assert.equal(autoChief.data.chief.phone, '3112223344');
    assert.equal(autoChief.data.chief.goalTarget, 150);

    const autoCoord = await cand3.req('POST', '/api/team', {
      role: 'coordinator',
      displayName: 'Pedro Coordinador',
      documentNumber: '11223344',
      phone: '3209998877',
      goalTarget: 80,
    });
    assert.equal(autoCoord.status, 201);
    assert.ok(autoCoord.data.member.username);
    assert.ok(autoCoord.data.temporaryPassword.length >= 12);
    assert.equal(autoCoord.data.member.documentNumber, '11223344');
    assert.equal(autoCoord.data.member.phone, '3209998877');
    assert.equal(autoCoord.data.member.goalTarget, 80);

    const cand3State = await cand3.req('GET', '/api/state');
    assert.equal(cand3State.data.chief.documentNumber, '45678912');
    assert.equal(cand3State.data.team[0].phone, '3209998877');
    assert.equal(cand3State.data.team[0].goalTarget, 80);

    // Delete second campaign also deletes its candidate
    const id2 = created2.data.campaign.id;
    const deleted = await admin.req('DELETE', `/api/admin/campaigns/${id2}`);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.campaigns.length, 2);
    const afterDeleteState = await admin.req('GET', '/api/state');
    assert.equal(afterDeleteState.data.systemOverview.accounts.filter((a) => a.campaignId === id2).length, 0);
  } finally {
    await env.cleanup();
  }
});

test('Global admin state attaches unlinked legacy campaign roles to their campaign instead of global admin', async () => {
  const env = await startEnv();
  try {
    const admin = new Client(env.baseUrl);
    assert.equal((await admin.req('POST', '/api/login', { username: 'admin', password: 'AdminPassword123!' })).status, 200);

    const created = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Unidos por Cotorra',
      candidateName: 'Ober Osorio',
      candidateDocument: '1065001122',
      candidatePhone: '3001112233',
      scopeType: 'municipality',
      department: 'Córdoba',
      municipality: 'Cotorra',
    });
    assert.equal(created.status, 201);
    const campId = created.data.campaign.id;

    // Simulate legacy/unmigrated DB rows where users lack campaign_id
    env.app.db.prepare("INSERT INTO users (display_name, username, role, password_hash, blocked, must_change_password, campaign_id) VALUES ('Líder Legado', 'lider.legado', 'leader', 'x:y', 0, 1, NULL)").run();
    env.app.db.prepare("UPDATE users SET campaign_id = NULL WHERE role = 'candidate'").run();

    const adminState = await admin.req('GET', '/api/state');
    const accounts = adminState.data.systemOverview.accounts;
    const candAcc = accounts.find((a) => a.role === 'candidate');
    const leaderAcc = accounts.find((a) => a.username === 'lider.legado');
    const sysAcc = accounts.find((a) => a.role === 'global_admin');

    assert.equal(candAcc.campaignId, campId);
    assert.equal(leaderAcc.campaignId, campId);
    assert.equal(sysAcc.campaignId, null);
  } finally {
    await env.cleanup();
  }
});
