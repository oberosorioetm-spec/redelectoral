import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';
import { generateTotpCode } from '../lib/mfa.mjs';

function req(port, path, { method = 'GET', body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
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

test('Login MFA lockout: repeated wrong TOTP with correct password triggers 429', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-login-mfa-lockout-'));
  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
    rateLimits: { loginFailMax: 3, loginUsernameMax: 5, passwordOpMax: 3 },
  });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  try {
    // Initial login & enable MFA
    const login = await req(port, '/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    assert.equal(login.status, 200);
    const { csrf } = JSON.parse(login.body);
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];

    const setup = await req(port, '/api/mfa/setup', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
      body: {},
    });
    assert.equal(setup.status, 200);
    const { secret } = JSON.parse(setup.body);

    const validCode = generateTotpCode(secret);
    const wrongCode = validCode === '000000' ? '999999' : '000000';

    // #2: Repeated wrong codes on /api/mfa/enable must lock out with 429
    for (let i = 0; i < 3; i += 1) {
      const badEnable = await req(port, '/api/mfa/enable', {
        method: 'POST',
        headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
        body: { totpCode: wrongCode },
      });
      assert.equal(badEnable.status, 400);
    }
    const lockedEnable = await req(port, '/api/mfa/enable', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
      body: { totpCode: validCode },
    });
    assert.equal(lockedEnable.status, 429, 'Expected /api/mfa/enable to lock out after repeated wrong codes');

    // Create a fresh user with MFA enabled directly via store to test login MFA lockout cleanly
    const freshApp = createApp({
      dbPath: join(dir, 'campaign2.sqlite'),
      adminUser: 'admin',
      adminPassword: 'AdminPassword123!',
      quiet: true,
      rateLimits: { loginFailMax: 3, loginUsernameMax: 5, passwordOpMax: 10 },
    });
    await freshApp.ready;
    await new Promise((resolve) => freshApp.server.listen(0, '127.0.0.1', resolve));
    const port2 = freshApp.server.address().port;

    try {
      const login2 = await req(port2, '/api/login', {
        method: 'POST',
        body: { username: 'admin', password: 'AdminPassword123!' },
      });
      const csrf2 = JSON.parse(login2.body).csrf;
      const cookie2 = String(login2.headers['set-cookie'] || '').split(';')[0];

      const setup2 = await req(port2, '/api/mfa/setup', {
        method: 'POST',
        headers: { Cookie: cookie2, 'X-CSRF-Token': csrf2 },
        body: {},
      });
      const secret2 = JSON.parse(setup2.body).secret;
      const validCode2 = generateTotpCode(secret2);
      const wrongCode2 = validCode2 === '000000' ? '999999' : '000000';

      const enabled2 = await req(port2, '/api/mfa/enable', {
        method: 'POST',
        headers: { Cookie: cookie2, 'X-CSRF-Token': csrf2 },
        body: { totpCode: validCode2 },
      });
      assert.equal(enabled2.status, 200);

      // Logout clears cookie and server session
      const newCsrf = JSON.parse(enabled2.body).csrf;
      const newCookie = String(enabled2.headers['set-cookie'] || '').split(';')[0];
      const logout = await req(port2, '/api/logout', {
        method: 'POST',
        headers: { Cookie: newCookie, 'X-CSRF-Token': newCsrf },
        body: {},
      });
      assert.equal(logout.status, 200);
      assert.match(String(logout.headers['set-cookie'] || ''), /Max-Age=0/);
      assert.match(String(logout.headers['set-cookie'] || ''), /HttpOnly/i);
      assert.match(String(logout.headers['set-cookie'] || ''), /SameSite=Strict/i);

      // Bug reproduction: correct password + wrong TOTP code repeated 3 times MUST trigger 429 on 4th attempt
      for (let i = 0; i < 3; i += 1) {
        const bad = await req(port2, '/api/login', {
          method: 'POST',
          body: { username: 'admin', password: 'AdminPassword123!', totpCode: wrongCode2 },
        });
        assert.equal(bad.status, 401, `Attempt ${i + 1} should return 401`);
      }
      const locked = await req(port2, '/api/login', {
        method: 'POST',
        body: { username: 'admin', password: 'AdminPassword123!', totpCode: wrongCode2 },
      });
      assert.equal(locked.status, 429, 'Expected /api/login to lock out after repeated wrong MFA codes even when password is correct');
    } finally {
      await freshApp.close();
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
