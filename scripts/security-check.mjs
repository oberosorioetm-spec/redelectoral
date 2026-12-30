import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT_DIR = join(import.meta.dirname, '..');
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

function stripJsonComments(raw) {
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function listFilesRecursively(dir, prefix = '') {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listFilesRecursively(full, rel));
    else if (entry.isFile()) results.push(rel);
  }
  return results;
}

// 1. SAST checks on backend & Worker modules
const backendFiles = [
  'worker.mjs',
  'server.mjs',
  'lib/app.mjs',
  'lib/app-core.mjs',
  'lib/security.mjs',
  'lib/validation.mjs',
  'lib/route-guard.mjs',
  'lib/mfa.mjs',
  'lib/store.mjs',
  'lib/supabase-store.mjs',
  'lib/xlsx.mjs',
];
const forbiddenBackendPatterns = [
  [/\beval\s*\(/, 'eval() is forbidden'],
  [/\bnew\s+Function\s*\(/, 'new Function() is forbidden'],
  [/child_process/, 'child_process import is forbidden'],
  [/\bMath\.random\s*\(/, 'Math.random() is forbidden in backend/Worker code'],
];
for (const file of backendFiles) {
  const content = readFileSync(join(ROOT_DIR, file), 'utf8');
  for (const [re, reason] of forbiddenBackendPatterns) {
    check(!re.test(content), `${file}: ${reason}`);
  }
}

// 2. Workers bundle hygiene (no Node-only sqlite/fs/dns or global-scope RNG/timers)
const workerFiles = ['worker.mjs', 'lib/app-core.mjs', 'lib/supabase-store.mjs', 'lib/security.mjs', 'lib/validation.mjs', 'lib/route-guard.mjs', 'lib/mfa.mjs', 'lib/xlsx.mjs'];
const topLevelDisallowedRe = /^(?:export\s+)?(?:const|let|var)\s+[^=\n]*=\s*(?:makePasswordHash|randomBytes|setInterval|setTimeout)\s*\(|^(?:makePasswordHash|randomBytes|setInterval|setTimeout)\s*\(/m;
for (const file of workerFiles) {
  const content = readFileSync(join(ROOT_DIR, file), 'utf8');
  check(!/from\s+['"]node:sqlite['"]/.test(content), `${file}: must not import node:sqlite`);
  check(!/from\s+['"]node:fs(\/promises)?['"]/.test(content), `${file}: must not import node:fs`);
  check(!/from\s+['"]node:dns(\/promises)?['"]/.test(content), `${file}: must not import node:dns`);
  check(!topLevelDisallowedRe.test(content), `${file}: must not call RNG or timers at module top level`);
}

// 3. Browser / config secret hygiene & source-map blocking
const secretPatterns = [
  /sb_secret_/i,
  /sb_publishable_/i,
  /supabase\.co/i,
  /eyJhbGci/,
  /SUPABASE_/,
  /SERVICE_ROLE/i,
  /RED_GLOBAL_ADMIN_PASSWORD/,
  /APP_ENCRYPTION_KEY/,
  /TURNSTILE_SECRET_KEY/,
  /sbp_[A-Za-z0-9]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /AKIA[0-9A-Z]{16}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /(?:sk|rk)_live_[A-Za-z0-9]{16,}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /process\.env/,
];
for (const rel of listFilesRecursively(join(ROOT_DIR, 'public'))) {
  if (rel.startsWith('vendor/')) continue;
  check(!rel.endsWith('.map'), `public/${rel}: source map files are forbidden in public/`);
  const content = readFileSync(join(ROOT_DIR, 'public', rel), 'utf8');
  check(!/sourceMappingURL\s*=/i.test(content), `public/${rel}: sourceMappingURL comment is forbidden in first-party assets`);
  for (const re of secretPatterns) {
    check(!re.test(content), `public/${rel}: matches forbidden pattern ${re}`);
  }
}

for (const rel of listFilesRecursively(join(ROOT_DIR, 'lib'))) {
  check(!rel.endsWith('.map'), `lib/${rel}: source map files are forbidden in lib/`);
}

// 3b. Real credential scan across backend modules and config files
const realCredentialPatterns = [
  /sbp_[A-Za-z0-9]{20,}/,
  /sb_secret_[A-Za-z0-9_]{8,}/,
  /AKIA[0-9A-Z]{16}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /(?:sk|rk)_live_[A-Za-z0-9]{16,}/,
  /sk-[A-Za-z0-9_-]{24,}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /xox[baprs]-[0-9A-Za-z-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
for (const file of [...backendFiles, 'wrangler.jsonc', 'package.json']) {
  const content = readFileSync(join(ROOT_DIR, file), 'utf8');
  for (const re of realCredentialPatterns) {
    check(!re.test(content), `${file}: matches real credential pattern ${re}`);
  }
}

// 4. wrangler.jsonc Zero Trust configuration check
const wranglerRaw = readFileSync(join(ROOT_DIR, 'wrangler.jsonc'), 'utf8');
const wrangler = JSON.parse(stripJsonComments(wranglerRaw));
check(wrangler.assets?.run_worker_first === true, 'wrangler.jsonc: assets.run_worker_first must be true');
check(Array.isArray(wrangler.compatibility_flags) && wrangler.compatibility_flags.includes('nodejs_compat'), 'wrangler.jsonc: nodejs_compat required');
check(wrangler.observability?.enabled === true, 'wrangler.jsonc: observability.enabled must be true');
check(wrangler.observability?.traces?.enabled === true, 'wrangler.jsonc: observability.traces.enabled must be true');
for (const re of [/sb_secret_/i, /sb_publishable_/i, /eyJhbGci/, /SUPABASE_SECRET_KEY/i]) {
  check(!re.test(wranglerRaw), `wrangler.jsonc: must not contain secret pattern ${re}`);
}

// 5. Automatic future-route authorization gate on lib/app-core.mjs
const appCore = readFileSync(join(ROOT_DIR, 'lib/app-core.mjs'), 'utf8');
const handleApiStart = appCore.indexOf('async function handleApi(');
const serverStart = appCore.indexOf('const server = createServer(');
check(handleApiStart > 0 && serverStart > handleApiStart, 'Could not locate handleApi bounds in lib/app-core.mjs');
const handleApiBody = appCore.slice(handleApiStart, serverStart);
const lines = handleApiBody.split(/\r?\n/);

const publicOrCustomAuthRoutes = new Set([
  'POST /api/metrics/event',
  'POST /api/login',
  'GET /api/state',
  'GET /api/events',
  'POST /api/change-password',
]);

for (let i = 0; i < lines.length; i += 1) {
  const m = lines[i].match(/if\s*\(\s*route\s*===\s*'([A-Z]+\s+\/api\/[^']+)'\s*\)/);
  if (!m) continue;
  const routeKey = m[1];
  if (publicOrCustomAuthRoutes.has(routeKey)) continue;
  const block = lines.slice(i, i + 8).join('\n');
  check(/requireSession\s*\(/.test(block), `lib/app-core.mjs route "${routeKey}" must call requireSession()`);
}

// 6. Additional GOVENTIA defense-in-depth static gates
const workerSrc = readFileSync(join(ROOT_DIR, 'worker.mjs'), 'utf8');
const wafIdx = workerSrc.indexOf('inspectUrlWaf(');
const botIdx = workerSrc.indexOf('isBadBotUserAgent(');
const firstAssetsIdx = workerSrc.indexOf('env.ASSETS.fetch(');
check(wafIdx > 0 && botIdx > 0 && firstAssetsIdx > 0 && wafIdx < firstAssetsIdx && botIdx < firstAssetsIdx, 'worker.mjs: inspectUrlWaf and isBadBotUserAgent must run before env.ASSETS.fetch');

const storeSrc = readFileSync(join(ROOT_DIR, 'lib/store.mjs'), 'utf8');
check(/audit_logs_no_update/.test(storeSrc) && /audit_logs_no_delete/.test(storeSrc), 'lib/store.mjs: audit_logs append-only triggers are required');

const migration019 = readFileSync(join(ROOT_DIR, 'supabase/migrations/019_security_audit_hardening.sql'), 'utf8');
check(/prevent_audit_log_tampering/.test(migration019) && /REVOKE UPDATE, DELETE ON TABLE public\.audit_logs/i.test(migration019), 'supabase/migrations/019_security_audit_hardening.sql: immutable audit_logs guard and REVOKE are required');

const pkgJson = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'));
check(Object.keys(pkgJson.dependencies || {}).length === 0, 'package.json: unexpected runtime dependencies detected (audit required)');

for (const pubJs of ['public/app.js', 'public/site.js']) {
  const content = readFileSync(join(ROOT_DIR, pubJs), 'utf8');
  check(!/\beval\s*\(/.test(content), `${pubJs}: eval() is forbidden`);
  check(!/\bnew\s+Function\s*\(/.test(content), `${pubJs}: new Function() is forbidden`);
  check(!/\bdocument\.write\s*\(/.test(content), `${pubJs}: document.write() is forbidden`);
}

if (failures.length) {
  console.error('SECURITY CHECK FAILED:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log('SECURITY CHECK PASSED: SAST, Workers hygiene, secrets, wrangler.jsonc, and API route auth gate OK.');
