import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

async function startTestApp() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-live-'));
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

  async openEvents() {
    const controller = new AbortController();
    const res = await fetch(`${this.baseUrl}/api/events`, {
      headers: this.cookie ? { Cookie: this.cookie } : {},
      signal: controller.signal,
    });
    if (!res.ok) {
      controller.abort();
      return { status: res.status, events: [], waitForEvent: async () => null, close: () => {} };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events = [];
    const waiters = [];

    const pump = async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(':')) continue;
            let event = 'message';
            let dataStr = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            const parsed = dataStr ? JSON.parse(dataStr) : null;
            const item = { event, data: parsed };
            events.push(item);
            for (let i = waiters.length - 1; i >= 0; i -= 1) {
              const w = waiters[i];
              if (w.predicate(item)) {
                waiters.splice(i, 1);
                clearTimeout(w.timer);
                w.resolve(item);
              }
            }
          }
        }
      } catch {
        // Stream aborted/closed
      }
    };
    pump();

    return {
      status: res.status,
      contentType: res.headers.get('content-type') || '',
      events,
      waitForEvent: (predicate, timeoutMs = 1500) => {
        const existing = events.find(predicate);
        if (existing) return Promise.resolve(existing);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            const idx = waiters.findIndex((w) => w.resolve === resolve);
            if (idx >= 0) waiters.splice(idx, 1);
            reject(new Error(`Timeout waiting for SSE event (${timeoutMs}ms)`));
          }, timeoutMs);
          waiters.push({ predicate, resolve, timer });
        });
      },
      close: () => controller.abort(),
    };
  }
}

test('GET /api/events requiere autenticación y transmite cambios en vivo aislados por campaña', async () => {
  const { baseUrl, cleanup } = await startTestApp();
  try {
    const anon = new Client(baseUrl);
    const anonRes = await fetch(`${baseUrl}/api/events`);
    assert.equal(anonRes.status, 401);

    const admin = new Client(baseUrl);
    await admin.login('admin', 'AdminPassword123!');

    const c1 = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Uno',
      candidateName: 'Carlos Uno',
      candidateDocument: '1001001',
      candidatePhone: '3001001001',
      scopeType: 'department',
      department: 'Córdoba',
    });
    assert.equal(c1.status, 201);
    const campaign1Id = Number(c1.data.campaign.id);

    const c2 = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Dos',
      candidateName: 'Lucía Dos',
      candidateDocument: '2002002',
      candidatePhone: '3002002002',
      scopeType: 'department',
      department: 'Antioquia',
    });
    assert.equal(c2.status, 201);

    const cand1 = new Client(baseUrl);
    await cand1.login(c1.data.candidateAccount.username, c1.data.candidateAccount.temporaryPassword);
    await cand1.req('POST', '/api/change-password', { password: 'Cand1Password!', confirmPassword: 'Cand1Password!' });

    const cand2 = new Client(baseUrl);
    await cand2.login(c2.data.candidateAccount.username, c2.data.candidateAccount.temporaryPassword);
    await cand2.req('POST', '/api/change-password', { password: 'Cand2Password!', confirmPassword: 'Cand2Password!' });

    const m1 = await cand1.req('POST', '/api/territories/municipalities', { name: 'Montería' });
    assert.equal(m1.status, 201);
    const l1 = await cand1.req('POST', '/api/territories/localities', {
      municipalityId: m1.data.municipality.id,
      kind: 'barrio',
      name: 'El Recreo',
    });
    assert.equal(l1.status, 201);

    const coordRes = await cand1.req('POST', '/api/team', {
      role: 'coordinator',
      displayName: 'Coord Uno',
      username: 'coord.uno.live',
      documentNumber: '777111',
      phone: '3101110000',
      goalTarget: 50,
      municipalityId: m1.data.municipality.id,
      temporaryPassword: 'CoordTempPass123!',
    });
    assert.equal(coordRes.status, 201);

    const leaderRes = await cand1.req('POST', '/api/team', {
      role: 'leader',
      displayName: 'Líder Uno',
      username: 'lider.uno.live',
      documentNumber: '888111',
      phone: '3101112233',
      goalTarget: 20,
      coordinatorId: coordRes.data.member.id,
      temporaryPassword: 'LeaderTempPass123!',
    });
    assert.equal(leaderRes.status, 201);
    const assignLoc = await cand1.req('PUT', `/api/leaders/${leaderRes.data.member.id}/localities`, {
      localityIds: [l1.data.locality.id],
    });
    assert.equal(assignLoc.status, 200);

    const adminStream = await admin.openEvents();
    const stream1 = await cand1.openEvents();
    const stream2 = await cand2.openEvents();

    assert.equal(adminStream.status, 200);
    assert.match(stream1.contentType, /text\/event-stream/i);
    await stream1.waitForEvent((e) => e.event === 'ready');
    await stream2.waitForEvent((e) => e.event === 'ready');
    await adminStream.waitForEvent((e) => e.event === 'ready');

    const leaderClient = new Client(baseUrl);
    await leaderClient.login(leaderRes.data.member.username, leaderRes.data.temporaryPassword);
    await leaderClient.req('POST', '/api/change-password', { password: 'Leader1Password!', confirmPassword: 'Leader1Password!' });

    // Mutation in Campaign 1: register supporter
    const sup = await leaderClient.req('POST', '/api/supporters', {
      documentNumber: '99887766',
      fullName: 'Simpatizante En Vivo',
      phone: '3159988776',
      municipalityId: m1.data.municipality.id,
      localityId: l1.data.locality.id,
      pollingPlace: 'IE Normal Superior',
      pollingTable: '4',
      acceptedSupport: true,
    });
    assert.equal(sup.status, 201);

    const evt1 = await stream1.waitForEvent(
      (e) => e.event === 'update' && e.data?.topic === 'supporters' && Number(e.data?.campaignId) === campaign1Id,
      1500,
    );
    assert.ok(evt1);

    // Campaign 2 must remain isolated and not receive Campaign 1 supporter events
    await new Promise((r) => setTimeout(r, 120));
    const leakedTo2 = stream2.events.filter((e) => e.event === 'update');
    assert.equal(leakedTo2.length, 0);

    // Verify supporter & sweep inside Campaign 1: cand1 receives, global_admin does not get flooded with sweeps
    await cand1.req('POST', `/api/supporters/${sup.data.supporter.id}/status`, { status: 'verified' });
    await leaderClient.req('POST', `/api/supporters/${sup.data.supporter.id}/sweep`, { voted: true });
    const sweepEvt = await stream1.waitForEvent((e) => e.event === 'update' && e.data?.topic === 'sweep', 1500);
    assert.ok(sweepEvt);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(
      adminStream.events.filter((e) => e.event === 'update' && (e.data?.topic === 'supporters' || e.data?.topic === 'sweep')).length,
      0,
    );

    // Territory creation updates campaign and global_admin counts live
    const m2 = await cand1.req('POST', '/api/territories/municipalities', { name: 'Lorica' });
    assert.equal(m2.status, 201);
    const adminTerrEvt = await adminStream.waitForEvent((e) => e.event === 'update' && e.data?.topic === 'territories', 1500);
    assert.ok(adminTerrEvt);

    // Admin campaign creation notifies global_admin
    const c3 = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Tres',
      candidateName: 'Pedro Tres',
      candidateDocument: '3003003',
      candidatePhone: '3003003003',
      scopeType: 'department',
      department: 'Sucre',
    });
    assert.equal(c3.status, 201);
    const adminEvt = await adminStream.waitForEvent((e) => e.event === 'update' && e.data?.topic === 'campaigns', 1500);
    assert.ok(adminEvt);

    stream1.close();
    stream2.close();
    adminStream.close();
    assert.equal(anon.cookie, '');
  } finally {
    await cleanup();
  }
});
