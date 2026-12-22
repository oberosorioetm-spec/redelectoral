import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';

const ROOT_DIR = join(import.meta.dirname, '..');
const PUBLIC_DIR = join(ROOT_DIR, 'public');

const FORBIDDEN_BROWSER_PATTERNS = [
  /sb_secret_/i,
  /sb_publishable_/i,
  /supabase\.co/i,
  /eyJhbGci/,
  /SUPABASE_/,
  /SERVICE_ROLE/i,
  /RED_GLOBAL_ADMIN_PASSWORD/,
  /process\.env/,
];

test('Browser code in public/ never contains secrets, API keys, or environment references', () => {
  const files = readdirSync(PUBLIC_DIR).filter((name) => !name.startsWith('.'));
  assert.ok(files.length >= 5, 'Expected public/ browser files to exist');

  for (const name of files) {
    const content = readFileSync(join(PUBLIC_DIR, name), 'utf8');
    for (const pattern of FORBIDDEN_BROWSER_PATTERNS) {
      assert.doesNotMatch(content, pattern, `public/${name} must not match forbidden pattern ${pattern}`);
    }
  }
});

test('.env.example has only placeholders and .gitignore/.dockerignore exclude all .env files', () => {
  const envExample = readFileSync(join(ROOT_DIR, '.env.example'), 'utf8');
  for (const pattern of [/sb_secret_/i, /sb_publishable_/i, /eyJhbGci/, /dghyasrojbagiozinhpl/i]) {
    assert.doesNotMatch(envExample, pattern, `.env.example must not contain real key/project ref (${pattern})`);
  }

  for (const ignoreFile of ['.gitignore', '.dockerignore']) {
    const content = readFileSync(join(ROOT_DIR, ignoreFile), 'utf8');
    assert.match(content, /^\.env$/m, `${ignoreFile} must ignore .env`);
    assert.match(content, /^\.env\.\*$/m, `${ignoreFile} must ignore .env.*`);
    assert.match(content, /^!\.env\.example$/m, `${ignoreFile} must allow !.env.example`);
  }
});

function rawGet(port, path) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('Static file server blocks dotfiles and path traversal and /api/health leaks no secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-sec-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    for (const blockedPath of ['/.env', '/.env.example', '/.git/config', '/.nojekyll', '/../.env', '/%2e%2e/.env']) {
      const res = await rawGet(port, blockedPath);
      assert.equal(res.status, 403, `Expected 403 for ${blockedPath}, got ${res.status}`);
    }

    const indexRes = await rawGet(port, '/');
    assert.equal(indexRes.status, 200);
    assert.match(String(indexRes.headers['content-type']), /text\/html/);

    const fallbackRes = await rawGet(port, '/acceso');
    assert.equal(fallbackRes.status, 200);
    assert.match(String(fallbackRes.headers['content-type']), /text\/html/);

    const healthRes = await rawGet(port, '/api/health');
    assert.equal(healthRes.status, 200);
    for (const pattern of [/sb_secret_/i, /sb_publishable_/i, /SUPABASE_/i, /AdminPassword123!/]) {
      assert.doesNotMatch(healthRes.body, pattern, `/api/health leaked ${pattern}`);
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
