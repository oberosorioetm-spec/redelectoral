import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../lib/app.mjs';
import { hasSessionCookie, patchInitialHtml, resolveInitialBodyTag } from '../lib/route-guard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('Boot helper maps route and session cookie to exact initial body tag', () => {
  assert.equal(hasSessionCookie(''), false);
  assert.equal(hasSessionCookie('other=1; red_session='), false);
  assert.equal(hasSessionCookie('other=1; red_session=abc123'), true);

  assert.equal(
    resolveInitialBodyTag({ pathname: '/', searchParams: new URLSearchParams(), cookieHeader: '' }),
    '<body class="welcome-active boot-pending" data-no-session="1">',
  );
  assert.equal(
    resolveInitialBodyTag({ pathname: '/', searchParams: new URLSearchParams('acceso=1'), cookieHeader: '' }),
    '<body class="auth-active boot-pending" data-no-session="1">',
  );
  assert.equal(
    resolveInitialBodyTag({ pathname: '/acceso', searchParams: new URLSearchParams(), cookieHeader: '' }),
    '<body class="auth-active boot-pending" data-no-session="1">',
  );
  assert.equal(
    resolveInitialBodyTag({ pathname: '/', searchParams: new URLSearchParams(), cookieHeader: 'red_session=tok123' }),
    '<body class="boot-pending">',
  );

  const patched = patchInitialHtml('<body class="boot-pending"><main></main></body>', {
    pathname: '/',
    searchParams: new URLSearchParams(),
    cookieHeader: '',
  });
  assert.equal(patched, '<body class="welcome-active boot-pending" data-no-session="1"><main></main></body>');
});

test('Static index.html, CSS, and app.js eliminate the faded topbar and "Preparando tu espacio" flash', async () => {
  const indexHtml = await readFile(join(root, 'public', 'index.html'), 'utf8');
  const stylesCss = await readFile(join(root, 'public', 'styles.css'), 'utf8');
  const appJs = await readFile(join(root, 'public', 'app.js'), 'utf8');

  assert.match(indexHtml, /<body class="boot-pending">/);
  assert.doesNotMatch(indexHtml, /Preparando tu espacio/);
  assert.match(stylesCss, /body\.boot-pending \.topbar/);
  assert.match(stylesCss, /body\.auth-active \.topbar/);
  assert.match(stylesCss, /@keyframes topbarDrop\s*\{\s*from\s*\{\s*opacity:\s*1;/);
  assert.match(appJs, /boot-pending/);
  assert.match(appJs, /dataset\?\.noSession === '1'/);
});

test('Server injects session-aware initial body class with Vary: Cookie and no-store', async () => {
  const app = createApp({ dbPath: ':memory:', quiet: true, enforceHttps: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    const anonHome = await get(port, '/');
    assert.equal(anonHome.status, 200);
    assert.match(anonHome.body, /<body class="welcome-active boot-pending" data-no-session="1">/);
    assert.match(String(anonHome.headers['cache-control']), /no-store/i);
    assert.match(String(anonHome.headers.vary), /cookie/i);

    const anonLogin = await get(port, '/?acceso=1');
    assert.equal(anonLogin.status, 200);
    assert.match(anonLogin.body, /<body class="auth-active boot-pending" data-no-session="1">/);

    const anonAcceso = await get(port, '/acceso');
    assert.equal(anonAcceso.status, 200);
    assert.match(anonAcceso.body, /<body class="auth-active boot-pending" data-no-session="1">/);

    const withCookie = await get(port, '/', { Cookie: 'red_session=something' });
    assert.equal(withCookie.status, 200);
    assert.match(withCookie.body, /<body class="boot-pending">/);
    assert.doesNotMatch(withCookie.body, /data-no-session/);
  } finally {
    await app.close();
  }
});
