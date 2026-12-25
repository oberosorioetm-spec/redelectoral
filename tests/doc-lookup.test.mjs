import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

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
  return (Array.isArray(sc) ? sc[0] : String(sc || '')).split(';')[0];
};

test('Consulta de documento: merges nombres+apellidos, computes edad, checks duplicates safely, and allows global_admin lookup', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-lookup-'));
  const currentYear = new Date().getFullYear();
  const mockFetch = async (url) => {
    const parsed = new URL(url);
    const doc = parsed.searchParams.get('documento');
    if (doc === '1234567890') {
      return new Response(JSON.stringify({
        data: {
          nombres: 'María José',
          apellidos: 'Gómez Ruiz',
          anio_nacimiento: 1990,
          departamento: 'Córdoba',
          municipio: 'Cotorra',
          puesto_votacion: 'I.E. Central',
          mesa: 7,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    quiet: true,
    adminUser: 'admin',
    adminPassword: 'AdminPassword1234!',
    enforceHttps: false,
    fetchImpl: mockFetch,
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    const adminLogin = await call(port, '/api/login', { method: 'POST', body: { username: 'admin', password: 'AdminPassword1234!' } });
    const adminHeaders = { Cookie: cookieFrom(adminLogin), 'X-CSRF-Token': adminLogin.json.csrf };

    // Configure mock electoral API
    assert.equal((await call(port, '/api/admin/api-config', {
      method: 'PUT',
      headers: adminHeaders,
      body: { baseUrl: 'https://api.censo.example/search', httpMethod: 'GET', docParam: 'documento', authType: 'none' },
    })).status, 200);

    // global_admin lookup succeeds and normalizes nombres, apellidos, fullName, age, department, municipality, puesto, mesa
    const adminLookup = await call(port, '/api/supporters/lookup', {
      method: 'POST',
      headers: adminHeaders,
      body: { documentNumber: '1234567890' },
    });
    assert.equal(adminLookup.status, 200);
    assert.equal(adminLookup.json.duplicate, false);
    assert.equal(adminLookup.json.status, 'found');
    assert.equal(adminLookup.json.candidateResult.firstName, 'María José');
    assert.equal(adminLookup.json.candidateResult.lastName, 'Gómez Ruiz');
    assert.equal(adminLookup.json.candidateResult.fullName, 'María José Gómez Ruiz');
    assert.equal(adminLookup.json.candidateResult.age, String(currentYear - 1990));
    assert.equal(adminLookup.json.candidateResult.department, 'Córdoba');
    assert.equal(adminLookup.json.candidateResult.municipalityName, 'Cotorra');
    assert.equal(adminLookup.json.candidateResult.pollingPlace, 'I.E. Central');
    assert.equal(adminLookup.json.candidateResult.pollingTable, '7');

    // Create campaign + candidate + 2 leaders
    const camp = await call(port, '/api/admin/campaigns', {
      method: 'POST',
      headers: adminHeaders,
      body: {
        name: 'Campaña Cotorra',
        candidateName: 'Carlos Cotorra',
        candidateDocument: '10001001',
        candidatePhone: '3001112233',
        department: 'Córdoba',
        municipality: 'Cotorra',
      },
    });
    const candLogin = await call(port, '/api/login', {
      method: 'POST',
      body: { username: camp.json.candidateAccount.username, password: camp.json.candidateAccount.temporaryPassword },
    });
    const candChange = await call(port, '/api/change-password', {
      method: 'POST',
      headers: { Cookie: cookieFrom(candLogin), 'X-CSRF-Token': candLogin.json.csrf },
      body: { password: 'CandPassword1234!', confirmPassword: 'CandPassword1234!' },
    });
    const candHeaders = { Cookie: cookieFrom(candChange), 'X-CSRF-Token': candChange.json.csrf };
    const candState = await call(port, '/api/state', { headers: { Cookie: cookieFrom(candChange) } });
    const muniId = candState.json.territories.municipalities[0].id;

    // Leader 1 registers 1234567890
    const reg = await call(port, '/api/supporters', {
      method: 'POST',
      headers: candHeaders,
      body: { documentNumber: '1234567890', fullName: 'María José Gómez Ruiz', municipalityId: muniId, acceptedSupport: true },
    });
    assert.equal(reg.status, 201);

    // Candidate (authorized) looking up 1234567890 gets duplicate: true WITH existingSupporter details
    const dupAuth = await call(port, '/api/supporters/lookup', {
      method: 'POST',
      headers: candHeaders,
      body: { documentNumber: '1234567890' },
    });
    assert.equal(dupAuth.status, 200);
    assert.equal(dupAuth.json.duplicate, true);
    assert.equal(dupAuth.json.status, 'duplicate');
    assert.equal(dupAuth.json.existingSupporter.fullName, 'María José Gómez Ruiz');

    // Leader 2 (different owner) gets duplicate: true WITHOUT leaking existingSupporter PII
    const l2Create = await call(port, '/api/team', {
      method: 'POST',
      headers: candHeaders,
      body: { displayName: 'Lider Dos', role: 'leader', documentNumber: '20002002', phone: '3004445566', municipalityId: muniId },
    });
    const l2Login = await call(port, '/api/login', {
      method: 'POST',
      body: { username: l2Create.json.member.username, password: l2Create.json.temporaryPassword },
    });
    const l2Change = await call(port, '/api/change-password', {
      method: 'POST',
      headers: { Cookie: cookieFrom(l2Login), 'X-CSRF-Token': l2Login.json.csrf },
      body: { password: 'Leader2Password1234!', confirmPassword: 'Leader2Password1234!' },
    });
    const dupOther = await call(port, '/api/supporters/lookup', {
      method: 'POST',
      headers: { Cookie: cookieFrom(l2Change), 'X-CSRF-Token': l2Change.json.csrf },
      body: { documentNumber: '1234567890' },
    });
    assert.equal(dupOther.status, 200);
    assert.equal(dupOther.json.duplicate, true);
    assert.equal(dupOther.json.existingSupporter, null);

    // UI contains dedicated Consulta de documento section and assisted Registraduría portal helper
    const js = readFileSync(join(import.meta.dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(js.includes("id: 'doc-lookup', label: 'Consulta de documento'"));
    assert.ok(js.includes('function renderDocumentLookup()'));
    assert.ok(js.includes("const REGISTRADURIA_CENSO_URL = 'https://consultacenso.registraduria.gov.co/';"));
    assert.ok(js.includes('function openRegistraduriaPortal('));
    assert.ok(js.includes('id="doc-lookup-registraduria-btn"'));
    assert.ok(js.includes('id="sup-registraduria-btn"'));
    assert.ok(!js.includes('/back/api/consulta'));
    assert.ok(!js.includes('captchaToken'));
    assert.ok(!js.includes('f5avraaaaaaaaaaaaaaaa_session_'));
    assert.ok(!js.includes('__cf_bm'));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
