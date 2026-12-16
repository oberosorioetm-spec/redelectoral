import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { createApp } from '../lib/app.mjs';

function extractZipEntryText(zipBuf, entryName) {
  let offset = 0;
  while (offset + 30 <= zipBuf.length && zipBuf.readUInt32LE(offset) === 0x04034b50) {
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = zipBuf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const payload = zipBuf.subarray(dataStart, dataStart + compSize);
    if (name === entryName) {
      return (method === 8 ? inflateRawSync(payload) : payload).toString('utf8');
    }
    offset = dataStart + compSize;
  }
  return null;
}

async function startTestApp() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-audit-'));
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
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json')
      ? await res.json().catch(() => ({}))
      : await res.text();
    if (data && typeof data === 'object' && data.csrf) this.csrf = data.csrf;
    return { status: res.status, headers: res.headers, data };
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
    name: 'Unidos por Antioquia',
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

  const leader2 = new Client(baseUrl);
  await leader2.login('lider.dos', 'LiderDosPass123!');
  await leader2.req('POST', '/api/change-password', { password: 'LiderDosReal123!', confirmPassword: 'LiderDosReal123!' });

  return {
    admin, candidate, chief, coord1, leader1, leader2,
    ids: {
      m1: m1.data.municipality.id,
      m2: m2.data.municipality.id,
      loc1: loc1.data.locality.id,
      loc2: loc2.data.locality.id,
      c1: c1.data.member.id,
      l1: l1.data.member.id,
      l2: l2.data.member.id,
    },
  };
}

test('#26 Key campaign mutations record audit entries with author/timestamp and are strictly scoped to candidate & chief', async () => {
  const env = await startTestApp();
  try {
    const { admin, candidate, chief, coord1, leader1, ids } = await setupHierarchy(env.baseUrl);

    assert.equal((await chief.req('PUT', `/api/coordinators/${ids.c1}/municipality`, { municipalityIds: [ids.m1] })).status, 200);
    await chief.req('PATCH', `/api/goals/${ids.l1}`, { goalTarget: 75 });
    const s1 = await leader1.req('POST', '/api/supporters', {
      documentNumber: '77700011',
      fullName: 'Simpatizante Auditado',
      municipalityId: ids.m1,
      localityId: ids.loc1,
      pollingPlace: 'Puesto 1',
      pollingTable: '2',
      acceptedSupport: true,
    });
    assert.equal(s1.status, 201);
    await coord1.req('POST', `/api/supporters/${s1.data.supporter.id}/status`, { status: 'retired' });

    // Candidate and chief can inspect audit logs
    const candAudit = await candidate.req('GET', '/api/audit');
    assert.equal(candAudit.status, 200);
    assert.ok(Array.isArray(candAudit.data.logs));
    assert.ok(candAudit.data.logs.some((log) => log.entityType === 'territory' && log.actorName === 'Carlos Jefe'));
    assert.ok(candAudit.data.logs.some((log) => log.action === 'goal_updated' && log.actorName === 'Carlos Jefe'));
    assert.ok(candAudit.data.logs.some((log) => log.action === 'supporter_status_changed' && log.actorName === 'Coord Uno'));

    const chiefState = await chief.req('GET', '/api/state');
    assert.ok(Array.isArray(chiefState.data.auditLogs));
    assert.ok(chiefState.data.auditLogs.length >= 4);

    // Other roles cannot read campaign audit logs
    assert.equal((await admin.req('GET', '/api/audit')).status, 403);
    assert.equal((await coord1.req('GET', '/api/audit')).status, 403);
    assert.equal((await leader1.req('GET', '/api/audit')).status, 403);
    assert.equal((await admin.req('GET', '/api/state')).data.auditLogs, undefined);
  } finally {
    await env.cleanup();
  }
});

test('#37 CSV report downloads enforce role boundaries and escape spreadsheet formula prefixes', async () => {
  const env = await startTestApp();
  try {
    const { admin, candidate, chief, coord1, leader1, leader2, ids } = await setupHierarchy(env.baseUrl);

    // Leader1 creates a supporter in Coord1 zone with a leading '=' name to test CSV injection neutralization
    assert.equal((await leader1.req('POST', '/api/supporters', {
      documentNumber: '88800011',
      fullName: '=HYPERLINK("http://evil") Ana',
      municipalityId: ids.m1,
      localityId: ids.loc1,
      pollingPlace: 'Puesto Uno',
      pollingTable: '5',
      acceptedSupport: true,
    })).status, 201);

    // Leader2 creates a supporter in Coord2 zone
    assert.equal((await leader2.req('POST', '/api/supporters', {
      documentNumber: '88800022',
      fullName: 'Pedro Zona Dos',
      municipalityId: ids.m2,
      localityId: ids.loc2,
      pollingPlace: 'Puesto Dos',
      pollingTable: '8',
      acceptedSupport: true,
    })).status, 201);

    // Candidate and Chief receive native Excel (.xlsx) with separate cells AND sanitized CSV
    const xlsxRes = await fetch(`${env.baseUrl}/api/reports/export?scope=supporters`, {
      headers: { Cookie: candidate.cookie },
    });
    assert.equal(xlsxRes.status, 200);
    assert.ok(xlsxRes.headers.get('content-type').includes('spreadsheetml.sheet'));
    assert.match(xlsxRes.headers.get('content-disposition') || '', /\.xlsx"/);
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    assert.equal(xlsxBuf.subarray(0, 2).toString('utf8'), 'PK');
    const sheetXml = extractZipEntryText(xlsxBuf, 'xl/worksheets/sheet1.xml');
    assert.ok(sheetXml);
    assert.ok(sheetXml.includes('<c r="A1"'));
    assert.ok(sheetXml.includes('<c r="B1"'));
    assert.ok(sheetXml.includes('<c r="C1"'));
    assert.ok(sheetXml.includes('88800011'));
    assert.ok(sheetXml.includes('88800022'));
    assert.ok(sheetXml.includes('&apos;=HYPERLINK'));

    const candCsv = await candidate.req('GET', '/api/reports/export?scope=supporters&format=csv');
    assert.equal(candCsv.status, 200);
    assert.ok(candCsv.headers.get('content-type').includes('text/csv'));
    assert.ok(candCsv.data.includes(';'));
    assert.ok(candCsv.data.includes('88800011'));
    assert.ok(candCsv.data.includes('88800022'));
    assert.ok(candCsv.data.includes("'=HYPERLINK"));

    const chiefGoalsCsv = await chief.req('GET', '/api/reports/export?scope=goals&format=csv');
    assert.equal(chiefGoalsCsv.status, 200);
    assert.ok(chiefGoalsCsv.data.includes('Líder Uno'));
    assert.ok(chiefGoalsCsv.data.includes('Líder Dos'));

    // Coordinator receives ONLY their own zone (88800011 / Líder Uno) and NEVER 88800022 / Líder Dos
    const coordSupCsv = await coord1.req('GET', '/api/reports/export?scope=supporters&format=csv');
    assert.equal(coordSupCsv.status, 200);
    assert.ok(coordSupCsv.data.includes('88800011'));
    assert.ok(!coordSupCsv.data.includes('88800022'));
    assert.ok(!coordSupCsv.data.includes('Pedro Zona Dos'));

    const coordGoalsCsv = await coord1.req('GET', '/api/reports/export?scope=goals&format=csv');
    assert.equal(coordGoalsCsv.status, 200);
    assert.ok(coordGoalsCsv.data.includes('Líder Uno'));
    assert.ok(!coordGoalsCsv.data.includes('Líder Dos'));

    // Global admin and leader are forbidden from downloading campaign reports
    assert.equal((await admin.req('GET', '/api/reports/export?scope=supporters')).status, 403);
    assert.equal((await leader1.req('GET', '/api/reports/export?scope=supporters')).status, 403);
  } finally {
    await env.cleanup();
  }
});
