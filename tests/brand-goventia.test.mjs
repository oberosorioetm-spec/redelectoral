import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import vm from 'node:vm';
import { createApp } from '../lib/app.mjs';

const ROOT = join(import.meta.dirname, '..');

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

function stripAllowedTechnicalIdentifiers(text) {
  return text
    .replace(/red_electoral_cookie_notice_v1/g, '')
    .replace(/red_electoral_remembered_user/g, '')
    .replace(/red-electoral-session/g, '')
    .replace(/RED_ELECTORAL_DB/g, '')
    .replace(/window\.__redColombiaInfo/g, '');
}

test('public/site.js exposes centralized window.GOVENTIA_BRAND configuration and logoSvg()', () => {
  const siteJs = readFileSync(join(ROOT, 'public', 'site.js'), 'utf8');
  const windowObj = { matchMedia: () => ({ matches: true }) };
  const docObj = {
    readyState: 'loading',
    addEventListener: () => {},
    querySelector: () => null,
    createElement: () => ({
      className: '',
      setAttribute: () => {},
      querySelector: () => null,
      classList: { add: () => {} },
      remove: () => {},
      innerHTML: '',
    }),
    body: { appendChild: () => {} },
  };
  const context = {
    window: windowObj,
    document: docObj,
    localStorage: { getItem: () => 'accepted', setItem: () => {} },
    navigator: { doNotTrack: '1' },
    location: { protocol: 'http:', hostname: 'localhost', pathname: '/' },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(siteJs, context, { filename: 'public/site.js' });
  const brand = windowObj.GOVENTIA_BRAND;
  assert.ok(brand, 'Expected window.GOVENTIA_BRAND to be defined');
  assert.equal(brand.name, 'GOVENTIA');
  assert.equal(brand.institutionalName, 'GOVENTIA COLOMBIA');
  assert.equal(brand.descriptor, 'Plataforma de gestión territorial.');
  assert.equal(brand.slogan, 'Tecnología para la gestión y organización territorial.');
  assert.equal(
    brand.description,
    'GOVENTIA es una plataforma tecnológica integral diseñada para facilitar la administración, organización, supervisión y seguimiento de estructuras territoriales mediante herramientas digitales.',
  );
  assert.equal(
    brand.heroDescription,
    'Centraliza la administración de tu estructura territorial, organiza equipos de trabajo y facilita el seguimiento de la información desde una plataforma integral.',
  );
  assert.equal(brand.exportPrefix, 'goventia');
  assert.equal(brand.logoSrc, './goventia-logo.png');
  assert.equal(typeof brand.logoImg, 'function');
  const img = brand.logoImg('w-brand-logo-mark', { alt: 'GOVENTIA' });
  assert.match(img, /src="\.\/goventia-logo\.png"/);
  assert.match(img, /class="w-brand-logo-mark"/);
  assert.match(img, /width="320"/);
  assert.match(img, /height="212"/);
  assert.match(img, /decoding="async"/);
  assert.match(img, /alt="GOVENTIA"/);
  const decImg = brand.logoImg('w-showcase-mark', { decorative: true });
  assert.match(decImg, /alt=""/);
  assert.match(decImg, /aria-hidden="true"/);
  assert.ok(siteJs.includes("const COOKIE_KEY = 'red_electoral_cookie_notice_v1';"), 'COOKIE_KEY must be preserved');
});

test('no visible commercial "Red Electoral" strings remain in public assets or mfa issuer', () => {
  const files = [
    'public/index.html',
    'public/privacidad.html',
    'public/terminos.html',
    'public/403.html',
    'public/404.html',
    'public/app.js',
    'public/site.js',
    'public/favicon.svg',
    'lib/mfa.mjs',
  ];
  for (const rel of files) {
    const raw = readFileSync(join(ROOT, rel), 'utf8');
    const cleaned = stripAllowedTechnicalIdentifiers(raw);
    assert.doesNotMatch(cleaned, /red\s+electoral/i, `Found lingering "Red Electoral" in ${rel}`);
    assert.doesNotMatch(cleaned, /redelectoral-/i, `Found lingering "redelectoral-" prefix in ${rel}`);
  }
});

test('landing page and auth UI in public/app.js use required GOVENTIA copy and preserved technical keys', () => {
  const appJs = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /BRAND\.name/);
  assert.match(appJs, /BRAND\.slogan\.toUpperCase\(\)/);
  assert.match(appJs, /BRAND\.heroDescription/);
  assert.match(appJs, /BRAND\.description/);
  assert.match(appJs, /CÓMO OPERA \$\{escapeHtml\(BRAND\.name\)\} EN TERRITORIO\./);
  assert.doesNotMatch(appJs, /LA ORGANIZACIÓN COMIENZA CON UNA BUENA HERRAMIENTA/);
  assert.match(appJs, /class="sidebar-brand"/);
  assert.ok(appJs.includes("const REMEMBERED_USER_KEY = 'red_electoral_remembered_user';"), 'REMEMBERED_USER_KEY must be preserved');
  assert.ok(appJs.includes("new BroadcastChannel('red-electoral-session')"), 'BroadcastChannel name must be preserved');
});

test('definitive GOVENTIA logo PNG is valid (<= 70KB), old PNGs removed, and referenced everywhere', () => {
  const full = join(ROOT, 'public', 'goventia-logo.png');
  const size = statSync(full).size;
  assert.ok(size > 1024 && size <= 70 * 1024, `goventia-logo.png size out of range: ${size}`);
  const buf = readFileSync(full);
  assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'goventia-logo.png must be a valid PNG');
  for (const old of ['goventia-logo-horizontal.png', 'goventia-logo-vertical.png', 'goventia-mark.png']) {
    assert.equal(existsSync(join(ROOT, 'public', old)), false, `Obsolete asset should be removed: ${old}`);
  }
  const favicon = readFileSync(join(ROOT, 'public', 'favicon.svg'), 'utf8');
  assert.match(favicon, /data:image\/png;base64,/);
  for (const rel of ['public/index.html', 'public/privacidad.html', 'public/terminos.html', 'public/403.html', 'public/404.html']) {
    const html = readFileSync(join(ROOT, rel), 'utf8');
    assert.match(html, /goventia-logo\.png/, `Missing definitive logo in ${rel}`);
    assert.doesNotMatch(html, /goventia-logo-(?:horizontal|vertical)\.png|goventia-mark\.png/, `Obsolete logo ref in ${rel}`);
  }
  const appJs = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /BRAND\.logoImg\('w-brand-logo-mark'/);
  assert.match(appJs, /BRAND\.logoImg\('auth-brand-logo'/);
  assert.match(appJs, /BRAND\.logoImg\('sidebar-brand-mark-img'/);
  assert.doesNotMatch(appJs, /goventia-logo-(?:horizontal|vertical)\.png|goventia-mark\.png/);
});

test('original brand color palette tokens remain intact in styles.css, welcome.css, and favicon.svg', () => {
  const styles = readFileSync(join(ROOT, 'public', 'styles.css'), 'utf8');
  const welcome = readFileSync(join(ROOT, 'public', 'welcome.css'), 'utf8');
  for (const token of ['#007aff', '#0066e6', '#339cff', '#0b132b', '#e8f1fb']) {
    assert.ok(styles.toLowerCase().includes(token), `Missing ${token} in public/styles.css`);
  }
  for (const token of ['#007aff', '#0058cc', '#0066e6', '#339cff', '#0a1429', '#eaf2fb']) {
    assert.ok(welcome.toLowerCase().includes(token), `Missing ${token} in public/welcome.css`);
  }
});

test('public/og-image.jpg exists, is compact (<= 100KB), and has valid JPEG header', () => {
  const ogPath = join(ROOT, 'public', 'og-image.jpg');
  const size = statSync(ogPath).size;
  assert.ok(size > 1024 && size <= 100 * 1024, `og-image.jpg size out of range: ${size}`);
  const buf = readFileSync(ogPath);
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);
});

test('HTTP integration: pages, JSON-LD, exports, and MFA otpauth URI expose GOVENTIA branding', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'goventia-brand-'));
  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  try {
    const home = await req(port, '/');
    assert.equal(home.status, 200);
    assert.match(home.body, /<title>GOVENTIA<\/title>/);
    assert.match(home.body, /href="\.\/favicon\.png\?v=3"/);
    assert.match(home.body, /href="\.\/favicon\.svg\?v=3"/);
    const jsonLdMatch = home.body.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(jsonLdMatch);
    const jsonLd = JSON.parse(jsonLdMatch[1]);
    assert.equal(jsonLd.name, 'GOVENTIA');
    assert.equal(jsonLd.alternateName, 'GOVENTIA COLOMBIA');
    assert.equal(jsonLd.url, 'https://app.goventia.workers.dev/');

    const favPath = join(ROOT, 'public', 'favicon.png');
    const favSize = statSync(favPath).size;
    assert.ok(favSize > 512 && favSize <= 15 * 1024, `favicon.png size out of range: ${favSize}`);
    assert.deepEqual([...readFileSync(favPath).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

    const favRes = await req(port, '/favicon.png');
    assert.equal(favRes.status, 200, 'Expected public 200 for /favicon.png');
    assert.match(String(favRes.headers['content-type']), /^image\/png/, 'Expected image/png for /favicon.png');

    const logoRes = await req(port, '/goventia-logo.png');
    assert.equal(logoRes.status, 200, 'Expected public 200 for /goventia-logo.png');
    assert.match(String(logoRes.headers['content-type']), /^image\/png/, 'Expected image/png for /goventia-logo.png');

    for (const page of ['/privacidad.html', '/terminos.html', '/403.html']) {
      const res = await req(port, page);
      assert.equal(res.status, 200, `Expected 200 for ${page}`);
      assert.match(res.body, /GOVENTIA/);
      assert.doesNotMatch(stripAllowedTechnicalIdentifiers(res.body), /red\s+electoral/i, `Old brand in ${page}`);
    }

    const login = await req(port, '/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    assert.equal(login.status, 200);
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];

    const notFound = await req(port, '/ruta-que-no-existe', { headers: { Cookie: cookie } });
    assert.equal(notFound.status, 404);
    assert.match(notFound.body, /GOVENTIA/);
    assert.doesNotMatch(notFound.body, /red\s+electoral/i);

    const adminStateRes = await req(port, '/api/state', { headers: { Cookie: cookie } });
    assert.equal(adminStateRes.status, 200);
    const adminCsrf = JSON.parse(adminStateRes.body).csrf;

    const candRes = await req(port, '/api/admin/campaigns', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': adminCsrf },
      body: {
        name: 'Organización Prueba GOVENTIA',
        candidateName: 'Ana Prueba',
        candidateDocument: '10010010',
        candidatePhone: '3001001010',
        scopeType: 'department',
        department: 'Córdoba',
      },
    });
    assert.equal(candRes.status, 201);
    const candAccount = JSON.parse(candRes.body).candidateAccount;
    const candLogin = await req(port, '/api/login', {
      method: 'POST',
      body: { username: candAccount.username, password: candAccount.temporaryPassword },
    });
    assert.equal(candLogin.status, 200);
    const candCookie = String(candLogin.headers['set-cookie'] || '').split(';')[0];
    const candState = await req(port, '/api/state', { headers: { Cookie: candCookie } });
    const candCsrf = JSON.parse(candState.body).csrf;
    const chgRes = await req(port, '/api/change-password', {
      method: 'POST',
      headers: { Cookie: candCookie, 'X-CSRF-Token': candCsrf },
      body: { password: 'CandRealPass123!', confirmPassword: 'CandRealPass123!' },
    });
    assert.equal(chgRes.status, 200);
    const activeCandCookie = chgRes.headers['set-cookie']
      ? String(chgRes.headers['set-cookie']).split(';')[0]
      : candCookie;

    const xlsxRes = await req(port, '/api/reports/export?scope=supporters&format=xlsx', {
      headers: { Cookie: activeCandCookie },
    });
    assert.equal(xlsxRes.status, 200);
    assert.match(String(xlsxRes.headers['content-disposition']), /filename="goventia-supporters-\d{4}-\d{2}-\d{2}\.xlsx"/);

    const csvRes = await req(port, '/api/reports/export?scope=supporters&format=csv', {
      headers: { Cookie: activeCandCookie },
    });
    assert.equal(csvRes.status, 200);
    assert.match(String(csvRes.headers['content-disposition']), /filename="goventia-supporters-\d{4}-\d{2}-\d{2}\.csv"/);

    // global_admin remains strictly forbidden (403) from campaign report exports
    const adminExport = await req(port, '/api/reports/export?scope=supporters&format=xlsx', {
      headers: { Cookie: cookie },
    });
    assert.equal(adminExport.status, 403);

    const mfaRes = await req(port, '/api/mfa/setup', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': adminCsrf },
      body: {},
    });
    assert.equal(mfaRes.status, 200);
    const { otpauthUri } = JSON.parse(mfaRes.body);
    assert.match(otpauthUri, /GOVENTIA/);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
