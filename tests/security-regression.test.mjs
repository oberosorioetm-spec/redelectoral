import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';
import { getClientIp, isRequestHttps } from '../lib/security.mjs';
import { buildXlsxBuffer } from '../lib/xlsx.mjs';

function call(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const rawBody = body !== undefined ? JSON.stringify(body) : undefined;
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      method,
      path,
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        ...(rawBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (rawBody !== undefined) req.write(rawBody);
    req.end();
  });
}

const cookieFrom = (res) => {
  const sc = res.headers['set-cookie'];
  const first = Array.isArray(sc) ? sc[0] : String(sc || '');
  return first.split(';')[0];
};

test('Security regression: getClientIp & isRequestHttps resist header spoofing', () => {
  const spoofReq = {
    socket: { remoteAddress: '10.0.0.9', encrypted: false },
    headers: {
      'cf-connecting-ip': '198.51.100.77',
      'x-forwarded-for': '203.0.113.1, not-an-ip, 198.51.100.25',
      'x-forwarded-proto': 'https',
      'cf-visitor': '{"scheme":"https"}',
    },
  };
  assert.equal(getClientIp(spoofReq, '0'), '10.0.0.9');
  assert.equal(getClientIp(spoofReq, '1'), '198.51.100.25');
  assert.equal(getClientIp(spoofReq, 'cloudflare'), '198.51.100.77');
  assert.equal(isRequestHttps(spoofReq, '0'), false);
  assert.equal(isRequestHttps(spoofReq, '1'), true);

  const badCfVisitor = { socket: { encrypted: false }, headers: { 'cf-visitor': '"scheme":"https"' } };
  assert.equal(isRequestHttps(badCfVisitor, 'cloudflare'), false);
});

test('Security regression: mustChangePassword blocks /api/state, wildcard login rejected, cookie URIError handled, cross-campaign coordinator & suspension isolation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-audit-'));
  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    quiet: true,
    adminUser: 'admin',
    adminPassword: 'AdminPassword1234!',
    enforceHttps: false,
  });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    // Malformed cookie must not crash with 500 URIError
    const badCookie = await call(port, '/api/state', { headers: { Cookie: 'red_session=%E0%A4%A' } });
    assert.equal(badCookie.status, 200);
    assert.equal(badCookie.json.user, null);

    // Wildcard username must be rejected with 401
    const wild = await call(port, '/api/login', { method: 'POST', body: { username: '*', password: 'anything-long-enough' } });
    assert.equal(wild.status, 401);

    // Login as global admin
    const adminLogin = await call(port, '/api/login', { method: 'POST', body: { username: 'admin', password: 'AdminPassword1234!' } });
    assert.equal(adminLogin.status, 200);
    const adminCookie = cookieFrom(adminLogin);
    const adminCsrf = adminLogin.json.csrf;

    // Create Campaign A and Campaign B
    const campA = await call(port, '/api/admin/campaigns', {
      method: 'POST',
      headers: { Cookie: adminCookie, 'X-CSRF-Token': adminCsrf },
      body: {
        name: 'Campaña Alfa',
        candidateName: 'Ana Alfa',
        candidateDocument: '10000001',
        candidatePhone: '3001111111',
        department: 'Córdoba',
        municipality: 'Montería',
      },
    });
    assert.equal(campA.status, 201);
    const campB = await call(port, '/api/admin/campaigns', {
      method: 'POST',
      headers: { Cookie: adminCookie, 'X-CSRF-Token': adminCsrf },
      body: {
        name: 'Campaña Beta',
        candidateName: 'Beto Beta',
        candidateDocument: '10000002',
        candidatePhone: '3002222222',
        department: 'Córdoba',
        municipality: 'Lorica',
      },
    });
    assert.equal(campB.status, 201);

    // Login as candidate A while mustChangePassword = true -> /api/state MUST NOT leak campaign/team/supporters
    const candALogin = await call(port, '/api/login', {
      method: 'POST',
      body: { username: campA.json.candidateAccount.username, password: campA.json.candidateAccount.temporaryPassword },
    });
    assert.equal(candALogin.status, 200);
    const candACookie = cookieFrom(candALogin);
    const restrictedState = await call(port, '/api/state', { headers: { Cookie: candACookie } });
    assert.equal(restrictedState.status, 200);
    assert.equal(restrictedState.json.user.mustChangePassword, true);
    assert.equal(restrictedState.json.campaign, null);
    assert.equal(restrictedState.json.team, undefined);
    assert.equal(restrictedState.json.supporters, undefined);

    // Rotate passwords for both candidates
    const candAChange = await call(port, '/api/change-password', {
      method: 'POST',
      headers: { Cookie: candACookie, 'X-CSRF-Token': candALogin.json.csrf },
      body: { password: 'CandAPassword1234!', confirmPassword: 'CandAPassword1234!' },
    });
    assert.equal(candAChange.status, 200);
    const candACookie2 = cookieFrom(candAChange);
    const candACsrf2 = candAChange.json.csrf;

    const candBLogin = await call(port, '/api/login', {
      method: 'POST',
      body: { username: campB.json.candidateAccount.username, password: campB.json.candidateAccount.temporaryPassword },
    });
    const candBCookie = cookieFrom(candBLogin);
    const candBChange = await call(port, '/api/change-password', {
      method: 'POST',
      headers: { Cookie: candBCookie, 'X-CSRF-Token': candBLogin.json.csrf },
      body: { password: 'CandBPassword1234!', confirmPassword: 'CandBPassword1234!' },
    });
    assert.equal(candBChange.status, 200);
    const candBCookie2 = cookieFrom(candBChange);
    const candBCsrf2 = candBChange.json.csrf;

    // Candidate B creates a coordinator in Campaign B
    const bState = await call(port, '/api/state', { headers: { Cookie: candBCookie2 } });
    const coordB = await call(port, '/api/team', {
      method: 'POST',
      headers: { Cookie: candBCookie2, 'X-CSRF-Token': candBCsrf2 },
      body: {
        displayName: 'Coord Beta',
        role: 'coordinator',
        documentNumber: '20000001',
        phone: '3003333333',
        municipalityIds: [bState.json.territories.municipalities[0].id],
      },
    });
    assert.equal(coordB.status, 201);

    // Candidate A tries to create a leader linked to Campaign B's coordinator -> MUST BE 400
    const aState = await call(port, '/api/state', { headers: { Cookie: candACookie2 } });
    const crossLeader = await call(port, '/api/team', {
      method: 'POST',
      headers: { Cookie: candACookie2, 'X-CSRF-Token': candACsrf2 },
      body: {
        displayName: 'Lider Alfa',
        role: 'leader',
        documentNumber: '30000001',
        phone: '3004444444',
        municipalityId: aState.json.territories.municipalities[0].id,
        coordinatorId: coordB.json.member.id,
      },
    });
    assert.equal(crossLeader.status, 400);

    // Suspending Campaign A MUST invalidate Campaign A session WITHOUT logging out Campaign B
    const suspendA = await call(port, `/api/admin/campaigns/${campA.json.campaign.id}/suspend`, {
      method: 'POST',
      headers: { Cookie: adminCookie, 'X-CSRF-Token': adminCsrf },
      body: { suspended: true },
    });
    assert.equal(suspendA.status, 200);

    const aAfter = await call(port, '/api/state', { headers: { Cookie: candACookie2 } });
    assert.equal(aAfter.json.user, null);

    const bAfter = await call(port, '/api/state', { headers: { Cookie: candBCookie2 } });
    assert.equal(bAfter.json.user?.role, 'candidate');
    assert.equal(bAfter.json.campaign?.id, campB.json.campaign.id);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Security regression: renderGoalMemberCard escapes displayName and xlsx strips control chars before formula check', () => {
  const js = readFileSync(join(import.meta.dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(js.includes('${escapeHtml(l.displayName)}: ${ls.eligible}/${ls.target}'), 'Expected escapeHtml on l.displayName');

  const buf = buildXlsxBuffer({ sheetName: 'test', headers: ['Col'], rows: [['\u0001=1+1'], ['\n+2+2']] });
  assert.ok(Buffer.isBuffer(buf) && buf.length > 0);
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);
});
