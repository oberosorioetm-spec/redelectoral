import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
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

test('#12 Bootstrap admin never prints plaintext password to console', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-checklist-12-'));
  const logged = [];
  const origLog = console.log;
  console.log = (...args) => logged.push(args.join(' '));
  let app = null;
  try {
    app = createApp({
      dbPath: join(dir, 'campaign.sqlite'),
      adminUser: 'admin',
      adminPassword: '',
      quiet: false,
    });
    await app.ready;
    const combined = logged.join('\n');
    assert.doesNotMatch(combined, /Contraseña temporal:/i, 'Plaintext password must never be logged');
  } finally {
    console.log = origLog;
    if (app) await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#16 Request handlers use async makePasswordHashAsync instead of blocking scryptSync', () => {
  const core = readFileSync(join(ROOT, 'lib', 'app-core.mjs'), 'utf8');
  const exportIdx = core.indexOf('export function createAppCore');
  assert.ok(exportIdx > 0);
  const body = core.slice(exportIdx);
  const syncCalls = body.match(/\bmakePasswordHash\(/g) || [];
  assert.equal(syncCalls.length, 0, `Expected 0 sync makePasswordHash() calls inside createAppCore, found ${syncCalls.length}`);
});

test('#14 SEO and OpenGraph URLs point to production Cloudflare Workers domain and og-image is compact', () => {
  const seoFiles = [
    'public/index.html',
    'public/privacidad.html',
    'public/terminos.html',
    'public/sitemap.xml',
    'public/robots.txt',
  ];
  for (const rel of seoFiles) {
    const content = readFileSync(join(ROOT, rel), 'utf8');
    assert.doesNotMatch(
      content,
      /redelectoral-production\.up\.railway\.app|redelectoral\.oberosorio-etm\.workers\.dev/i,
      `Stale domain found in ${rel}`,
    );
    assert.match(
      content,
      /goventia\.oberosorio-etm\.workers\.dev/i,
      `Expected production Cloudflare Workers domain in ${rel}`,
    );
  }
  const ogSize = statSync(join(ROOT, 'public', 'og-image.jpg')).size;
  assert.ok(ogSize <= 100 * 1024, `og-image.jpg should be <= 100KB, got ${ogSize}`);
});

test('#15 Long lists (supporters, audit, sweep) are paginated in public/app.js', () => {
  const appJs = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /function paginateItems\(/, 'Expected paginateItems helper in public/app.js');
  assert.match(appJs, /function renderPaginationBar\(/, 'Expected renderPaginationBar helper in public/app.js');
  assert.match(appJs, /paginateItems\(visible,\s*listPages\.supporters/, 'Expected supporters list to be paginated');
  assert.match(appJs, /paginateItems\(visibleLogs,\s*listPages\.audit/, 'Expected audit log list to be paginated');
  assert.match(appJs, /paginateItems\(visible,\s*listPages\.sweep/, 'Expected sweep list to be paginated');
});

test('Supporter creation form displays privacy notice consent with link to privacidad.html', () => {
  const appJs = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /autorizó el tratamiento de sus datos personales conforme a la <a href="\.\/privacidad\.html"/);
});

test('Keyboard skip-link and truthful legal disclosures are present', () => {
  const indexHtml = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
  const styles = readFileSync(join(ROOT, 'public', 'styles.css'), 'utf8');
  const privacidad = readFileSync(join(ROOT, 'public', 'privacidad.html'), 'utf8');
  const terminos = readFileSync(join(ROOT, 'public', 'terminos.html'), 'utf8');
  assert.match(indexHtml, /class="skip-link" href="#app"/);
  assert.match(styles, /\.skip-link:focus-visible/);
  assert.match(styles, /textarea:focus-visible,\s*summary:focus-visible/);
  assert.match(privacidad, /Cloudflare Workers/);
  assert.match(privacidad, /Supabase/);
  assert.match(privacidad, /Sin entrenamiento de IA/);
  assert.match(privacidad, /Menores de edad/);
  assert.match(terminos, /no se promete un 100%/i);
  assert.match(terminos, /cargos ocultos/i);
  assert.match(terminos, /derechos de autor/i);
});

test('Mobile polish: thumb zone bottom nav, 44px tap targets, inputmode tel, one-time-code, safe-area', () => {
  const styles = readFileSync(join(ROOT, 'public', 'styles.css'), 'utf8');
  const appJs = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  const indexHtml = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(indexHtml, /viewport-fit=cover/);
  assert.match(styles, /\.mobile-nav-bar\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?bottom:\s*max\(12px,\s*env\(safe-area-inset-bottom/);
  assert.match(styles, /\.mobile-nav-trigger\s*\{[\s\S]*?color:\s*#fff;[\s\S]*?background:\s*linear-gradient\(/);
  assert.match(styles, /::view-transition\s*\{\s*pointer-events:\s*none;/);
  assert.match(styles, /\.auth-quiet-footer a\s*\{[\s\S]*?min-height:\s*44px;/);
  assert.match(appJs, /skipTransition/);
  assert.match(appJs, /async function withSubmitBusy\(/);
  assert.match(appJs, /function bindSearchInput\([\s\S]*?setTimeout\(/);
  const coordMunisIdx = appJs.indexOf('[data-coord-munis-form]');
  assert.ok(coordMunisIdx > 0);
  const coordMunisBlock = appJs.slice(coordMunisIdx, coordMunisIdx + 900);
  assert.doesNotMatch(coordMunisBlock, /data\.candidateName/);
  assert.doesNotMatch(styles, /\.team-filter-chip\s*\{\s*flex:\s*0 1 auto;\s*min-height:\s*40px;/);
  assert.match(styles, /\.show-password\s*\{\s*min-height:\s*44px;/);
  assert.match(appJs, /inputmode="tel"/);
  assert.match(appJs, /autocomplete="one-time-code"/);
});

test('Structured data JSON-LD in index.html is valid Schema.org SoftwareApplication', () => {
  const indexHtml = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
  const match = indexHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(match, 'Expected JSON-LD script block in public/index.html');
  const data = JSON.parse(match[1]);
  assert.equal(data['@context'], 'https://schema.org');
  assert.equal(data['@type'], 'SoftwareApplication');
  assert.equal(data.name, 'GOVENTIA');
  assert.equal(data.url, 'https://goventia.oberosorio-etm.workers.dev/');
});

test('Territory selector covers all 33 departments and unique descriptions for all 30 Córdoba municipalities', () => {
  const col = readFileSync(join(ROOT, 'public', 'colombia.js'), 'utf8');
  const match = col.match(/window\.COLOMBIA_DIVIPOLA\s*=\s*(\{[\s\S]*\});?/);
  assert.ok(match);
  const divipola = JSON.parse(match[1]);
  const depts = Object.keys(divipola);
  assert.equal(depts.length, 33);
  const cordoba = divipola['Córdoba'];
  assert.equal(cordoba.length, 30);
  const appJs = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /id="w-dept-select"/);
  for (const name of cordoba) {
    assert.ok(appJs.includes(`'${name}': { subregion:`), `Missing description entry for ${name}`);
  }
  for (const dept of depts) {
    assert.ok(appJs.includes(`'${dept}': { region:`), `Missing department entry for ${dept}`);
  }
});

test('#21, #19, #10 Directory listing disabled, no stack traces exposed, cross-origin blocked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-checklist-21-'));
  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  try {
    // Login first so authenticated unknown/directory paths hit static handler
    const login = await req(port, '/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    assert.equal(login.status, 200);
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];

    // #21: No directory listing
    for (const dirPath of ['/vendor/', '/vendor', '/lib/', '/.data/']) {
      const res = await req(port, dirPath, { headers: { Cookie: cookie } });
      assert.ok([302, 403, 404].includes(res.status), `Expected 302/403/404 for ${dirPath}, got ${res.status}`);
      assert.doesNotMatch(res.body, /Index of\s*\//i, `Directory listing exposed at ${dirPath}`);
      assert.doesNotMatch(res.body, /purify\.min\.js/i, `Directory contents exposed at ${dirPath}`);
    }

    // #19: Error response contains no stack trace or absolute path
    const badRes = await req(port, '/api/non-existent-route', { headers: { Cookie: cookie } });
    assert.equal(badRes.status, 404);
    assert.doesNotMatch(badRes.body, /\bat\s+[\w.$]+\s*\(|\bnode_modules\b|lib[\\/]app-core\.mjs/i);

    // #10: Cross-origin API read exposes no ACAO header; mutating cross-origin request is blocked (403)
    const crossGet = await req(port, '/api/state', {
      headers: { Cookie: cookie, Origin: 'https://evil.example' },
    });
    assert.equal(crossGet.headers['access-control-allow-origin'], undefined);
    const crossPost = await req(port, '/api/supporters', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'https://evil.example' },
      body: { fullName: 'Test' },
    });
    assert.equal(crossPost.status, 403);
    assert.equal(crossPost.headers['access-control-allow-origin'], undefined);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
