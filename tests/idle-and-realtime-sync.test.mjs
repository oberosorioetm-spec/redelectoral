import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../lib/app.mjs';

async function startTestApp(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-sync-'));
  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    enforceHttps: false,
    quiet: true,
    ...extra,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return {
    app,
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

class TestClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
    this.csrf = '';
  }

  async req(method, path, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (this.cookie) headers.Cookie = this.cookie;
    if (method !== 'GET' && this.csrf) headers['X-CSRF-Token'] = this.csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data?.csrf) this.csrf = data.csrf;
    return { status: res.status, data };
  }

  tokenHash() {
    const raw = decodeURIComponent(this.cookie.split('=')[1] || '');
    return createHash('sha256').update(raw).digest('hex');
  }
}

test('Idle timeout defaults to 15m, background checks never reset last_seen_at, real activity keeps session alive, expired sessions cannot be reactivated', async () => {
  const env = await startTestApp();
  try {
    const admin = new TestClient(env.baseUrl);
    const login = await admin.req('POST', '/api/login', { username: 'admin', password: 'AdminPassword123!' });
    assert.equal(login.status, 200);

    const stateRes = await admin.req('GET', '/api/state');
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.data.sessionMeta.idleTimeoutMs, 15 * 60 * 1000);
    assert.ok(stateRes.data.syncSignature);

    // Backdate last_seen_at to 10 minutes ago
    const digest = admin.tokenHash();
    const tenMinAgo = Date.now() - 10 * 60 * 1000;
    env.app.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(tenMinAgo, digest);

    // Background session check & sync state MUST NOT reset last_seen_at
    const check = await admin.req('GET', `/api/session/check?since=${encodeURIComponent(stateRes.data.syncSignature)}`, undefined, { 'X-Red-Sync': 'background' });
    assert.equal(check.status, 200);
    assert.equal(check.data.valid, true);
    assert.equal(check.data.dbConnected, true);
    assert.equal(check.data.changed, false);
    assert.ok(check.data.idleRemainingMs <= 5 * 60 * 1000 + 2000);

    const syncState = await admin.req('GET', '/api/state?sync=1');
    assert.equal(syncState.status, 200);

    const rowAfterBg = env.app.db.prepare('SELECT last_seen_at FROM sessions WHERE token_hash = ?').get(digest);
    assert.equal(Number(rowAfterBg.last_seen_at), tenMinAgo, 'Background checks must not reset idle timer');

    // Explicit real user activity DOES refresh last_seen_at
    const act = await admin.req('POST', '/api/session/activity', {});
    assert.equal(act.status, 200);
    assert.equal(act.data.ok, true);
    const rowAfterAct = env.app.db.prepare('SELECT last_seen_at FROM sessions WHERE token_hash = ?').get(digest);
    assert.ok(Number(rowAfterAct.last_seen_at) > tenMinAgo + 60_000, 'Real user activity must refresh last_seen_at');

    // Backdate past 15 minutes idle -> expired!
    const sixteenMinAgo = Date.now() - 16 * 60 * 1000;
    env.app.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(sixteenMinAgo, digest);

    // Private API, session/check, and session/activity must ALL reject with 401 and NOT reactivate
    assert.equal((await admin.req('GET', '/api/session/check')).status, 401);
    assert.equal((await admin.req('POST', '/api/session/activity', {})).status, 401);
    assert.equal((await admin.req('GET', '/api/admin/security-events')).status, 401);
    assert.equal(env.app.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(digest).n, 0);
  } finally {
    await env.close();
  }
});

test('Live sync signature catches INSERT/UPDATE/DELETE across stateless mode and isolates campaigns strictly', async () => {
  const env = await startTestApp({ statelessSse: true, enableSseHeartbeat: false });
  try {
    const admin = new TestClient(env.baseUrl);
    await admin.req('POST', '/api/login', { username: 'admin', password: 'AdminPassword123!' });

    // Create Campaign A and Campaign B
    const cA = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Alfa',
      candidateName: 'Ana Alfa',
      candidateDocument: '100100100',
      candidatePhone: '3001001000',
      department: 'Córdoba',
      municipality: 'Montería',
    });
    const cB = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Beta',
      candidateName: 'Beto Beta',
      candidateDocument: '200200200',
      candidatePhone: '3002002000',
      department: 'Antioquia',
      municipality: 'Medellín',
    });
    assert.equal(cA.status, 201);
    assert.equal(cB.status, 201);

    const candA = new TestClient(env.baseUrl);
    await candA.req('POST', '/api/login', { username: cA.data.candidateAccount.username, password: cA.data.candidateAccount.temporaryPassword });
    await candA.req('POST', '/api/change-password', { password: 'CandAPassword123!', confirmPassword: 'CandAPassword123!' });

    const candB = new TestClient(env.baseUrl);
    await candB.req('POST', '/api/login', { username: cB.data.candidateAccount.username, password: cB.data.candidateAccount.temporaryPassword });
    await candB.req('POST', '/api/change-password', { password: 'CandBPassword123!', confirmPassword: 'CandBPassword123!' });

    const initA = await candA.req('GET', '/api/state');
    const initB = await candB.req('GET', '/api/state');
    let sigA = initA.data.syncSignature;
    const sigB = initB.data.syncSignature;

    // 1. Add coordinator in Campaign A -> Campaign A sees changed:true, Campaign B sees changed:false
    const coordRes = await candA.req('POST', '/api/team', {
      role: 'coordinator',
      displayName: 'Coord Alfa',
      documentNumber: '555111',
      phone: '3115551111',
      goalTarget: 40,
    });
    assert.equal(coordRes.status, 201);
    const chkA1 = await candA.req('GET', `/api/session/check?since=${encodeURIComponent(sigA)}`);
    assert.equal(chkA1.data.changed, true);
    assert.ok(chkA1.data.state.team.some((m) => m.id === coordRes.data.member.id));
    sigA = chkA1.data.syncSignature;

    const chkB1 = await candB.req('GET', `/api/session/check?since=${encodeURIComponent(sigB)}`);
    assert.equal(chkB1.data.changed, false, 'Campaign B must not see Campaign A team changes');

    // 2. Add leader in Campaign A -> Campaign A detects immediately
    const leaderRes = await candA.req('POST', '/api/team', {
      role: 'leader',
      displayName: 'Líder Alfa',
      documentNumber: '555222',
      phone: '3115552222',
      goalTarget: 20,
      coordinatorId: coordRes.data.member.id,
    });
    assert.equal(leaderRes.status, 201);
    const chkA2 = await candA.req('GET', `/api/session/check?since=${encodeURIComponent(sigA)}`);
    assert.equal(chkA2.data.changed, true);
    assert.ok(chkA2.data.state.team.some((m) => m.id === leaderRes.data.member.id));
    sigA = chkA2.data.syncSignature;

    // 3. Register supporter in Campaign A -> detected immediately
    const supRes = await candA.req('POST', '/api/supporters', {
      documentNumber: '88776655',
      fullName: 'Persona Realtime',
      phone: '3008877665',
      acceptedSupport: true,
    });
    assert.equal(supRes.status, 201);
    const chkA3 = await candA.req('GET', `/api/session/check?since=${encodeURIComponent(sigA)}`);
    assert.equal(chkA3.data.changed, true);
    assert.equal(chkA3.data.state.supporters.filter((s) => s.documentNumber === '88776655').length, 1);
    sigA = chkA3.data.syncSignature;

    // 4. Update supporter -> detected immediately
    const updSup = await candA.req('PATCH', `/api/supporters/${supRes.data.supporter.id}`, {
      fullName: 'Persona Realtime Editada',
    });
    assert.equal(updSup.status, 200);
    const chkA4 = await candA.req('GET', `/api/session/check?since=${encodeURIComponent(sigA)}`);
    assert.equal(chkA4.data.changed, true);
    assert.equal(chkA4.data.state.supporters.find((s) => s.id === supRes.data.supporter.id)?.fullName, 'Persona Realtime Editada');
    sigA = chkA4.data.syncSignature;

    // 5. Delete leader -> disappears immediately
    const delLeader = await candA.req('DELETE', `/api/team/${leaderRes.data.member.id}`);
    assert.equal(delLeader.status, 200);
    const chkA5 = await candA.req('GET', `/api/session/check?since=${encodeURIComponent(sigA)}`);
    assert.equal(chkA5.data.changed, true);
    assert.equal(chkA5.data.state.team.some((m) => m.id === leaderRes.data.member.id), false);
    sigA = chkA5.data.syncSignature;

    // 6. Unchanged check returns changed:false without duplicating state
    const chkNoChange = await candA.req('GET', `/api/session/check?since=${encodeURIComponent(sigA)}`);
    assert.equal(chkNoChange.data.changed, false);
    assert.equal(chkNoChange.data.state, undefined);
  } finally {
    await env.close();
  }
});
