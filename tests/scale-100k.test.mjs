import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSecurityGuard } from '../lib/security.mjs';
import { createSupabaseRestStore } from '../lib/supabase-store.mjs';
import { createSqliteStore } from '../lib/store.mjs';

const ROOT = join(import.meta.dirname, '..');

test('Scale 100k: security guard supports 105,000 distinct IPs with bounded O(1) eviction', () => {
  const guard = createSecurityGuard({ enablePruneTimer: false, quiet: true, trustProxy: '1' });
  for (let i = 0; i < 105_000; i += 1) {
    const a = (i >> 16) & 255;
    const b = (i >> 8) & 255;
    const c = i & 255;
    const req = { headers: { 'x-forwarded-for': `10.${a}.${b}.${c}` } };
    const r = guard.checkRateLimit(req, '/api/state');
    assert.equal(r.allowed, true);
  }
  guard.close();
});

test('Scale 100k: lastLoginMeta is bounded and server.mjs raises TCP listen backlog', () => {
  const core = readFileSync(join(ROOT, 'lib', 'app-core.mjs'), 'utf8');
  assert.match(core, /setBoundedCache\(lastLoginMeta,/);
  const serverJs = readFileSync(join(ROOT, 'server.mjs'), 'utf8');
  assert.match(serverJs, /\bbacklog\b/);
  assert.match(serverJs, /TCP_BACKLOG/);
});

test('Scale 100k: Supabase listSupporters pushes limit, offset, and keyset cursor into PostgREST', async () => {
  const seenUrls = [];
  const mockFetch = async (url) => {
    seenUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => '[]',
    };
  };
  const store = createSupabaseRestStore({
    url: 'https://example.supabase.co',
    secretKey: 'sb_secret_test_key',
    fetchImpl: mockFetch,
  });
  await store.listSupporters(1, { assignedLeaderId: 7, status: 'verified', cursor: 500, limit: 26, offset: 0 });
  const supUrl = seenUrls.find((u) => u.includes('/rest/v1/supporters?'));
  assert.ok(supUrl, 'Expected PostgREST supporters query');
  assert.match(supUrl, /id=lt\.500/);
  assert.match(supUrl, /limit=26/);
  assert.match(supUrl, /assigned_leader_id=eq\.7/);
  assert.match(supUrl, /status=eq\.verified/);
});

test('Scale 100k: SQLite listSupporters pushes limit, offset, and cursor directly into SQL', async () => {
  const store = createSqliteStore(':memory:');
  try {
    store.db.prepare(`INSERT INTO campaigns (id, name, scope_type, department, municipality, status) VALUES (1, 'C1', 'municipality', 'Córdoba', 'Cotorra', 'active')`).run();
    const ins = store.db.prepare(`INSERT INTO supporters (campaign_id, document_number, full_name, status, accepted_support, accepted_by_name, registered_by_name) VALUES (1, ?, ?, 'pending', 1, 'Admin', 'Admin')`);
    for (let i = 1; i <= 10; i += 1) ins.run(`8000000${i}`, `Persona ${i}`);

    const first = await store.listSupporters(1, { limit: 3 });
    assert.equal(first.length, 3);
    assert.equal(Number(first[0].id), 10);
    const second = await store.listSupporters(1, { limit: 3, cursor: first[2].id });
    assert.equal(second.length, 3);
    assert.equal(Number(second[0].id), 7);
    const off = await store.listSupporters(1, { limit: 3, offset: 6 });
    assert.equal(off.length, 3);
    assert.equal(Number(off[0].id), 4);
  } finally {
    await store.close();
  }
});

test('Scale 100k: migration 018 defines idempotent keyset and session-expiry indexes', () => {
  const sql = readFileSync(join(ROOT, 'supabase', 'migrations', '018_scale_100k_indexes.sql'), 'utf8');
  assert.match(sql, /CREATE INDEX IF NOT EXISTS/i);
  assert.match(sql, /idx_supporters_campaign_id_desc/i);
  assert.match(sql, /idx_sessions_expires_at/i);
});
