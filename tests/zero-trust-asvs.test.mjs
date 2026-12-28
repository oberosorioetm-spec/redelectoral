import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';
import { generateTotpCode } from '../lib/mfa.mjs';

function req(port, path, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const r = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

async function startApp(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-zt-'));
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
    port,
    close: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Zero Trust: TOTP MFA enrollment, anti-replay, one-time recovery codes, and disable guard', async () => {
  const env = await startApp();
  try {
    const login1 = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserA/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    assert.equal(login1.status, 200);
    let cookie = String(login1.headers['set-cookie']?.[0] || '').split(';')[0];
    let csrf = JSON.parse(login1.body).csrf;

    // Setup MFA
    const setupRes = await req(env.port, '/api/mfa/setup', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'User-Agent': 'BrowserA/1.0' },
      body: {},
    });
    assert.equal(setupRes.status, 200);
    const { secret, otpauthUri } = JSON.parse(setupRes.body);
    assert.match(secret, /^[A-Z2-7]{20,}$/);
    assert.match(otpauthUri, /^otpauth:\/\/totp\//);

    // Enable MFA
    const code1 = generateTotpCode(secret);
    const enableRes = await req(env.port, '/api/mfa/enable', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'User-Agent': 'BrowserA/1.0' },
      body: { totpCode: code1 },
    });
    assert.equal(enableRes.status, 200);
    const enableData = JSON.parse(enableRes.body);
    assert.equal(enableData.recoveryCodes.length, 8);
    cookie = String(enableRes.headers['set-cookie']?.[0] || '').split(';')[0];
    csrf = enableData.csrf;

    // Login without MFA code -> mfaRequired: true and NO session cookie
    const challenge = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserA/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    assert.equal(challenge.status, 200);
    assert.equal(JSON.parse(challenge.body).mfaRequired, true);
    assert.equal(challenge.headers['set-cookie'], undefined);

    // Login with wrong TOTP -> 401
    const badMfa = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserA/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!', totpCode: '000000' === code1 ? '111111' : '000000' },
    });
    assert.equal(badMfa.status, 401);

    // Replay same TOTP step used at enable -> rejected (401)
    const replay = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserA/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!', totpCode: code1 },
    });
    assert.equal(replay.status, 401);

    // One-time recovery code succeeds once, fails on reuse
    const recCode = enableData.recoveryCodes[0];
    const recOk = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserA/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!', recoveryCode: recCode },
    });
    assert.equal(recOk.status, 200);
    const recReuse = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserA/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!', recoveryCode: recCode },
    });
    assert.equal(recReuse.status, 401);

    // Disable MFA requires password + valid fresh TOTP step
    const recCookie = String(recOk.headers['set-cookie']?.[0] || '').split(';')[0];
    const recCsrf = JSON.parse(recOk.body).csrf;
    const futureCode = generateTotpCode(secret, { timestamp: Date.now() + 30_000 });
    const disableRes = await req(env.port, '/api/mfa/disable', {
      method: 'POST',
      headers: { Cookie: recCookie, 'X-CSRF-Token': recCsrf, 'User-Agent': 'BrowserA/1.0' },
      body: { currentPassword: 'AdminPassword123!', totpCode: futureCode },
    });
    assert.equal(disableRes.status, 200);
  } finally {
    await env.close();
  }
});

test('Zero Trust: requireAdminMfa blocks admin mutations until MFA is enrolled', async () => {
  const env = await startApp({ requireAdminMfa: true });
  try {
    const login = await req(env.port, '/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    assert.equal(login.status, 200);
    const loginData = JSON.parse(login.body);
    assert.equal(loginData.user.mfaEnrollmentRequired, true);
    let cookie = String(login.headers['set-cookie']?.[0] || '').split(';')[0];
    let csrf = loginData.csrf;

    const blocked = await req(env.port, '/api/admin/campaigns', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
      body: { name: 'Test', candidateName: 'Ana Test', candidateDocument: '123456', candidatePhone: '3001234567', department: 'Córdoba', municipality: 'Montería' },
    });
    assert.equal(blocked.status, 428);

    const setup = await req(env.port, '/api/mfa/setup', { method: 'POST', headers: { Cookie: cookie, 'X-CSRF-Token': csrf }, body: {} });
    const { secret } = JSON.parse(setup.body);
    const enabled = await req(env.port, '/api/mfa/enable', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
      body: { totpCode: generateTotpCode(secret) },
    });
    assert.equal(enabled.status, 200);
    cookie = String(enabled.headers['set-cookie']?.[0] || '').split(';')[0];
    csrf = JSON.parse(enabled.body).csrf;

    const allowed = await req(env.port, '/api/admin/campaigns', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
      body: { name: 'Campaña MFA', candidateName: 'Ana Test', candidateDocument: '12345678', candidatePhone: '3001234567', department: 'Córdoba', municipality: 'Montería' },
    });
    assert.equal(allowed.status, 201);
  } finally {
    await env.close();
  }
});

test('Zero Trust: idle expiration, UA hijack revocation, step-up reauth, and sensitive export auditing', async () => {
  const env = await startApp({ sessionIdleMinutes: 30, reauthWindowMinutes: 15 });
  try {
    // 1. Login with UA-A, verify UA-B hijack kills session permanently
    const loginA = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserA/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    const cookieA = String(loginA.headers['set-cookie']?.[0] || '').split(';')[0];

    const hijack = await req(env.port, '/api/admin/security-events', {
      headers: { Cookie: cookieA, 'User-Agent': 'AttackerAgent/9.9' },
    });
    assert.equal(hijack.status, 401);

    const origAfterHijack = await req(env.port, '/api/admin/security-events', {
      headers: { Cookie: cookieA, 'User-Agent': 'BrowserA/1.0' },
    });
    assert.equal(origAfterHijack.status, 401, 'Hijacked session must be permanently invalidated');

    // 2. Idle timeout revocation
    const loginB = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserB/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    let cookieB = String(loginB.headers['set-cookie']?.[0] || '').split(';')[0];
    let csrfB = JSON.parse(loginB.body).csrf;
    const rawTokB = decodeURIComponent(cookieB.split('=')[1]);
    const digestB = createHash('sha256').update(rawTokB).digest('hex');
    env.app.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(Date.now() - 45 * 60_000, digestB);
    assert.equal((await req(env.port, '/api/admin/security-events', { headers: { Cookie: cookieB, 'User-Agent': 'BrowserB/1.0' } })).status, 401);
    assert.equal((await req(env.port, '/dashboard', { headers: { Cookie: cookieB, 'User-Agent': 'BrowserB/1.0' } })).status, 302);

    // 3. Step-up re-authentication gates critical operations and rotates session
    const loginC = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'BrowserC/1.0' },
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    const cookieC = String(loginC.headers['set-cookie']?.[0] || '').split(';')[0];
    const csrfC = JSON.parse(loginC.body).csrf;
    const digestC = createHash('sha256').update(decodeURIComponent(cookieC.split('=')[1])).digest('hex');
    env.app.db.prepare('UPDATE sessions SET reauth_at = ? WHERE token_hash = ?').run(Date.now() - 30 * 60_000, digestC);

    const staleDelete = await req(env.port, '/api/admin/campaigns/1', {
      method: 'DELETE',
      headers: { Cookie: cookieC, 'X-CSRF-Token': csrfC, 'User-Agent': 'BrowserC/1.0' },
    });
    assert.equal(staleDelete.status, 428);
    assert.equal(JSON.parse(staleDelete.body).reauthRequired, true);

    const reauthRes = await req(env.port, '/api/auth/reauthenticate', {
      method: 'POST',
      headers: { Cookie: cookieC, 'X-CSRF-Token': csrfC, 'User-Agent': 'BrowserC/1.0' },
      body: { currentPassword: 'AdminPassword123!' },
    });
    assert.equal(reauthRes.status, 200);
    const cookieC2 = String(reauthRes.headers['set-cookie']?.[0] || '').split(';')[0];
    const csrfC2 = JSON.parse(reauthRes.body).csrf;
    assert.notEqual(cookieC2, cookieC, 'Reauth must rotate session token');

    // Create campaign + candidate to test export auditing
    const campRes = await req(env.port, '/api/admin/campaigns', {
      method: 'POST',
      headers: { Cookie: cookieC2, 'X-CSRF-Token': csrfC2, 'User-Agent': 'BrowserC/1.0' },
      body: { name: 'Campaña Audit', candidateName: 'Carlos Audit', candidateDocument: '99887766', candidatePhone: '3009998877', department: 'Córdoba', municipality: 'Montería' },
    });
    assert.equal(campRes.status, 201);
    const camp = JSON.parse(campRes.body);

    const candLogin = await req(env.port, '/api/login', {
      method: 'POST',
      headers: { 'User-Agent': 'CandBrowser/1.0' },
      body: { username: camp.candidateAccount.username, password: camp.candidateAccount.temporaryPassword },
    });
    let candCookie = String(candLogin.headers['set-cookie']?.[0] || '').split(';')[0];
    let candCsrf = JSON.parse(candLogin.body).csrf;
    const candPw = await req(env.port, '/api/change-password', {
      method: 'POST',
      headers: { Cookie: candCookie, 'X-CSRF-Token': candCsrf, 'User-Agent': 'CandBrowser/1.0' },
      body: { csrf: candCsrf, password: 'CandidateStrongPassword1!', confirmPassword: 'CandidateStrongPassword1!' },
    });
    candCookie = String(candPw.headers['set-cookie']?.[0] || '').split(';')[0];
    candCsrf = JSON.parse(candPw.body).csrf;

    const expRes = await req(env.port, '/api/reports/export?scope=supporters&format=csv', {
      headers: { Cookie: candCookie, 'User-Agent': 'CandBrowser/1.0' },
    });
    assert.equal(expRes.status, 200);

    const auditRes = await req(env.port, '/api/audit', {
      headers: { Cookie: candCookie, 'User-Agent': 'CandBrowser/1.0' },
    });
    assert.equal(auditRes.status, 200);
    assert.ok(JSON.parse(auditRes.body).logs.some((l) => l.action === 'report_exported'));

    const secEvents = JSON.parse((await req(env.port, '/api/admin/security-events', {
      headers: { Cookie: cookieC2, 'User-Agent': 'BrowserC/1.0' },
    })).body);
    assert.ok(secEvents.countsByEvent.session_hijack_suspected >= 1);
    assert.ok(secEvents.countsByEvent.session_idle_expired >= 1);
    assert.ok(secEvents.countsByEvent.sensitive_export >= 1);
    assert.ok(secEvents.countsByEvent.sensitive_audit_read >= 1);
    assert.ok(secEvents.countsByEvent.reauth_required >= 1);
  } finally {
    await env.close();
  }
});
