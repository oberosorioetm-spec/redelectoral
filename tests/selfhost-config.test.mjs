import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT_DIR = join(import.meta.dirname, '..');

const FORBIDDEN_SECRET_PATTERNS = [
  /sb_secret_/i,
  /sb_publishable_/i,
  /eyJhbGci/,
  /dghyasrojbagiozinhpl/i,
  /sbp_/,
];

test('docker-compose.yml enforces internal app exposure, HTTPS, proxy trust, healthcheck, and hardened Caddy', () => {
  const compose = readFileSync(join(ROOT_DIR, 'docker-compose.yml'), 'utf8');

  assert.doesNotMatch(compose, /^version:/m, 'docker-compose.yml should omit obsolete version key');

  const appSection = compose.split(/\n  caddy:/)[0];
  assert.match(appSection, /build:\s*\./);
  assert.match(appSection, /expose:\s*\n\s*-\s*["']?3000["']?/);
  assert.doesNotMatch(appSection, /ports:/, 'app service must not publish port 3000 publicly');
  assert.match(appSection, /FORCE_HTTPS:\s*["']?\$\{FORCE_HTTPS:-1\}["']?/);
  assert.match(appSection, /TRUST_PROXY:\s*["']?\$\{TRUST_PROXY:-1\}["']?/);
  assert.match(appSection, /\/api\/health/);
  assert.match(appSection, /no-new-privileges:true/);
  assert.match(appSection, /cap_drop:\s*\n\s*-\s*ALL/);

  const caddySection = compose.split(/\n  caddy:/)[1] || '';
  assert.match(caddySection, /image:\s*caddy:2-alpine/);
  assert.match(caddySection, /condition:\s*service_healthy/);
  assert.match(caddySection, /["']?80:80["']?/);
  assert.match(caddySection, /["']?443:443["']?/);
  assert.match(caddySection, /["']?443:443\/udp["']?/);
  assert.match(caddySection, /\.\/Caddyfile:\/etc\/caddy\/Caddyfile:ro/);
  assert.match(caddySection, /caddy_data:\/data/);
  assert.match(caddySection, /caddy_config:\/config/);
  assert.match(caddySection, /no-new-privileges:true/);
  assert.match(caddySection, /cap_drop:\s*\n\s*-\s*ALL/);
  assert.match(caddySection, /cap_add:\s*\n\s*-\s*NET_BIND_SERVICE/);
});

test('Caddyfile configures domain TLS, SSE streaming, compression, Server header removal, and edge blocks', () => {
  const caddy = readFileSync(join(ROOT_DIR, 'Caddyfile'), 'utf8');

  assert.match(caddy, /^\{\$APP_DOMAIN:localhost\}\s*\{/m);
  assert.match(caddy, /encode\s+zstd\s+gzip/);
  assert.match(caddy, /header\s+-Server/);
  assert.match(caddy, /reverse_proxy\s+app:3000/);
  assert.match(caddy, /flush_interval\s+-1/);
  assert.match(caddy, /\/\.env\*/);
  assert.match(caddy, /\/\.git\*/);
  assert.match(caddy, /respond\s+@blocked\s+403/);
  assert.doesNotMatch(caddy, /^\s*email\s+\{\$/m, 'Caddyfile must not leave an active unquoted email {$...} directive');
});

test('.env.example includes APP_DOMAIN=localhost and self-hosting files contain zero secrets', () => {
  const envExample = readFileSync(join(ROOT_DIR, '.env.example'), 'utf8');
  assert.match(envExample, /^APP_DOMAIN=localhost$/m);

  for (const file of ['docker-compose.yml', 'Caddyfile', '.env.example', 'DEPLOY_SELFHOSTED.md']) {
    const content = readFileSync(join(ROOT_DIR, file), 'utf8');
    for (const pattern of FORBIDDEN_SECRET_PATTERNS) {
      assert.doesNotMatch(content, pattern, `${file} must not contain secret pattern ${pattern}`);
    }
  }
});
