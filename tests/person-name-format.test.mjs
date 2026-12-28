import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../lib/app.mjs';
import { formatPersonName, validatePersonName } from '../lib/validation.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

class Client {
  constructor(baseUrl) { this.baseUrl = baseUrl; this.cookie = ''; this.csrf = ''; }
  async req(method, path, body = null) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) headers['X-CSRF-Token'] = this.csrf;
    if (body !== null) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data?.csrf) this.csrf = data.csrf;
    return { status: res.status, data };
  }
  async login(username, password) {
    const r = await this.req('POST', '/api/login', { username, password });
    if (r.status === 200 && r.data?.csrf) this.csrf = r.data.csrf;
    return r;
  }
}

test('formatPersonName and validatePersonName normalize each word to Title Case in es-CO', () => {
  assert.equal(formatPersonName('ober osorio orozco'), 'Ober Osorio Orozco');
  assert.equal(formatPersonName('OBER OSORIO OROZCO'), 'Ober Osorio Orozco');
  assert.equal(formatPersonName('  mArÍa   josé  gÓmez-ruiz '), 'María José Gómez-Ruiz');
  assert.equal(formatPersonName("d'angelo o'connor"), "D'Angelo O'Connor");
  assert.equal(formatPersonName(''), '');

  assert.equal(validatePersonName('ober osorio orozco'), 'Ober Osorio Orozco');
  assert.equal(validatePersonName('OBER OSORIO OROZCO'), 'Ober Osorio Orozco');
  assert.equal(validatePersonName('a'), null);
  assert.equal(validatePersonName('bad\x00name'), null);
});

test('API normalizes candidateName, displayName, and fullName while preserving campaign name casing', async () => {
  const app = createApp({ dbPath: ':memory:', quiet: true, enforceHttps: false, adminPassword: 'AdminStrongPassword123!' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const admin = new Client(baseUrl);
    assert.equal((await admin.login('admin', 'AdminStrongPassword123!')).status, 200);

    const created = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Unidos por cotorra',
      scopeType: 'municipality',
      department: 'Córdoba',
      municipality: 'Cotorra',
      candidateName: 'ober osorio orozco',
      candidateDocument: '1007299001',
      candidatePhone: '3001234567',
      candidateUsername: 'ober.cand',
      candidateTemporaryPassword: 'CandTempPassword123!',
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.campaign.name, 'Unidos por cotorra');
    assert.equal(created.data.campaign.candidate_name, 'Ober Osorio Orozco');
    assert.equal(created.data.candidateAccount.displayName, 'Ober Osorio Orozco');

    const cand = new Client(baseUrl);
    assert.equal((await cand.login(created.data.candidateAccount.username, created.data.candidateAccount.temporaryPassword)).status, 200);
    assert.equal(
      (await cand.req('POST', '/api/change-password', {
        password: 'CandNewPassword123!',
        confirmPassword: 'CandNewPassword123!',
      })).status,
      200,
    );
    const st = await cand.req('GET', '/api/state');
    assert.equal(st.data.user.displayName, 'Ober Osorio Orozco');

    const chief = await cand.req('POST', '/api/candidate/chief', {
      displayName: 'MARÍA JOSÉ PÉREZ',
      username: 'maria.jefe',
      temporaryPassword: 'ChiefTempPassword123!',
    });
    assert.equal(chief.status, 201);
    assert.equal(chief.data.chief.display_name, 'María José Pérez');

    const sup = await cand.req('POST', '/api/supporters', {
      fullName: 'JUAN CARLOS GÓMEZ',
      documentNumber: '1002003004',
      phone: '3001234567',
      acceptedSupport: true,
    });
    assert.equal(sup.status, 201);
    assert.equal(sup.data.supporter.fullName, 'Juan Carlos Gómez');
  } finally {
    await app.close();
  }
});

test('public/app.js formats person names in header, state, and form inputs', async () => {
  const appJs = await readFile(join(root, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /function formatPersonName\(/);
  assert.match(appJs, /formatPersonName\(state\.user\.displayName\)/);
  assert.match(appJs, /PERSON_NAME_FIELDS/);
});
