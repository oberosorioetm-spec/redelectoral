import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

async function startTestApp() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-election-'));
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

test('#25 Chief sets unique campaign election date and candidate can update it with audit metadata and role/date validation', async () => {
  const env = await startTestApp();
  try {
    const admin = new Client(env.baseUrl);
    assert.equal((await admin.login('admin', 'AdminPassword123!')).status, 200);

    const candCreate = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Unidos por Cotorra',
      candidateName: 'Laura Gómez',
      candidateDocument: '10101010',
      candidatePhone: '3001112233',
      scopeType: 'municipality',
      department: 'Córdoba',
      municipality: 'Cotorra',
    });
    assert.equal(candCreate.status, 201);

    const candidate = new Client(env.baseUrl);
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

    const chief = new Client(env.baseUrl);
    await chief.login('carlos.jefe', 'ChiefTempPass123!');
    await chief.req('POST', '/api/change-password', { password: 'ChiefRealPass123!', confirmPassword: 'ChiefRealPass123!' });

    await chief.req('POST', '/api/team', {
      displayName: 'Marta Coord',
      username: 'marta.coord',
      role: 'coordinator',
      documentNumber: '30303030',
      phone: '3003333333',
      goalTarget: 100,
      temporaryPassword: 'CoordPass123!',
    });
    const coordinator = new Client(env.baseUrl);
    await coordinator.login('marta.coord', 'CoordPass123!');
    await coordinator.req('POST', '/api/change-password', { password: 'CoordRealPass123!', confirmPassword: 'CoordRealPass123!' });

    // Initial state has no election_date
    const initial = await candidate.req('GET', '/api/state');
    assert.equal(initial.data.campaign.election_date ?? null, null);

    // Invalid calendar dates or empty values fail with 400
    assert.equal((await chief.req('PUT', '/api/campaign/election-date', { electionDate: '2027-02-30' })).status, 400);
    assert.equal((await chief.req('PUT', '/api/campaign/election-date', { electionDate: 'invalid' })).status, 400);
    assert.equal((await chief.req('PUT', '/api/campaign/election-date', { electionDate: '' })).status, 400);

    // Coordinator & admin cannot set campaign election date
    assert.equal((await coordinator.req('PUT', '/api/campaign/election-date', { electionDate: '2027-10-24' })).status, 403);
    assert.equal((await admin.req('PUT', '/api/campaign/election-date', { electionDate: '2027-10-24' })).status, 403);

    // Chief fixes the initial election date
    const setRes = await chief.req('PUT', '/api/campaign/election-date', { electionDate: '2027-10-24' });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.data.campaign.election_date, '2027-10-24');
    assert.equal(setRes.data.campaign.election_date_updated_by_name, 'Carlos Jefe');
    assert.equal(setRes.data.campaign.election_date_updated_by_role, 'chief');
    assert.ok(setRes.data.campaign.election_date_updated_at);

    // Candidate can update the unique date and audit metadata reflects candidate
    const updRes = await candidate.req('PUT', '/api/campaign/election-date', { electionDate: '2027-10-31' });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.data.campaign.election_date, '2027-10-31');
    assert.equal(updRes.data.campaign.election_date_updated_by_name, 'Laura Gómez');
    assert.equal(updRes.data.campaign.election_date_updated_by_role, 'candidate');

    // Persisted in GET /api/state for chief & coordinator too
    const coordState = await coordinator.req('GET', '/api/state');
    assert.equal(coordState.data.campaign.election_date, '2027-10-31');
  } finally {
    await env.cleanup();
  }
});
