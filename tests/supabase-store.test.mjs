import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseRestStore } from '../lib/store.mjs';
import { createApp } from '../lib/app.mjs';

test('createSupabaseRestStore escapes ILIKE wildcards and maps 23505 duplicates', async () => {
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', cache: init.cache, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    if (url.includes('/users?username=ilike.')) {
      return new Response(JSON.stringify([
        { id: 1, username: 'ana_perez', display_name: 'Ana' },
        { id: 2, username: 'anaxperez', display_name: 'Other' },
      ]), { status: 200 });
    }
    if (url.includes('/municipalities') && init.method === 'POST') {
      return new Response(JSON.stringify({ code: '23505', message: 'duplicate key value' }), { status: 409 });
    }
    if (url.includes('/rpc/replace_leader_localities')) {
      return new Response(null, { status: 204 });
    }
    if (url.includes('/leader_localities')) {
      return new Response(JSON.stringify([{ leader_id: 7, locality_id: 10 }]), { status: 200 });
    }
    if (url.includes('/localities')) {
      return new Response(JSON.stringify([{ id: 10, municipality_id: 3, name: 'El Poblado', kind: 'barrio' }]), { status: 200 });
    }
    if (url.includes('/municipalities')) {
      return new Response(JSON.stringify([{ id: 3, name: 'Medellín' }]), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const store = createSupabaseRestStore({
    url: 'https://example.supabase.co',
    secretKey: 'sb_secret_test',
    fetchImpl: fakeFetch,
  });

  const user = await store.findUserByUsername('ANA_PEREZ');
  assert.equal(user.id, 1);
  assert.match(calls[0].url, /ana%5C_perez/i);
  assert.equal(calls[0].headers.apikey, 'sb_secret_test');
  assert.equal(calls[0].cache, 'no-store');
  assert.equal(calls[0].headers['Cache-Control'], 'no-store');

  await assert.rejects(() => store.createMunicipality('Medellín'), (err) => err.code === 'DUPLICATE');

  const locs = await store.replaceLeaderLocalities(7, [10]);
  assert.equal(locs.length, 1);
  assert.equal(locs[0].municipalityName, 'Medellín');
  const rpcCall = calls.find((c) => c.url.includes('/rpc/replace_leader_localities'));
  assert.deepEqual(rpcCall.body, { p_leader_id: 7, p_locality_ids: [10] });
});

test('createApp selects supabase backend when explicit credentials are provided', async () => {
  const fakeFetch = async (url, init = {}) => {
    if (url.includes('/users?role=eq.global_admin')) {
      return new Response(JSON.stringify([{ id: 1 }]), { status: 200 });
    }
    if (url.includes('/campaigns?id=eq.1')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (init.method === 'POST') return new Response(JSON.stringify([]), { status: 201 });
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const app = createApp({
    supabaseUrl: 'https://example.supabase.co',
    supabaseSecretKey: 'sb_secret_test',
    fetchImpl: fakeFetch,
    quiet: true,
  });

  assert.equal(app.backend, 'supabase');
  await app.ready;
  await app.close();
});

test('createApp refuses silent SQLite fallback in production or partial Supabase config', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevUrl = process.env.SUPABASE_URL;
  const prevSecret = process.env.SUPABASE_SECRET_KEY;
  const prevPubUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevAllow = process.env.ALLOW_LOCAL_SQLITE;

  try {
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.ALLOW_LOCAL_SQLITE;

    process.env.NODE_ENV = 'production';
    delete process.env.SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    assert.throws(() => createApp({ quiet: true }), /SUPABASE_URL.*SUPABASE_SECRET_KEY/i);

    process.env.NODE_ENV = 'development';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    assert.throws(() => createApp({ quiet: true }), /SUPABASE_SECRET_KEY/i);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = prevSecret;
    if (prevPubUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = prevPubUrl;
    if (prevService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevService;
    if (prevAllow === undefined) delete process.env.ALLOW_LOCAL_SQLITE; else process.env.ALLOW_LOCAL_SQLITE = prevAllow;
  }
});

test('createSupabaseRestStore preserves member goalTarget, documentNumber, and phone when profile columns are not yet migrated', async () => {
  const users = [];
  const sessions = [];
  let nextId = 10;

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (url.includes('/rest/v1/sessions') && method === 'POST') {
      sessions.push(body);
      return new Response(null, { status: 201 });
    }

    if (url.includes('/rest/v1/sessions') && method === 'GET') {
      const m = url.match(/token_hash=eq\.([^&]+)/);
      const tokenHash = m ? decodeURIComponent(m[1]) : '';
      const s = sessions.find((row) => row.token_hash === tokenHash);
      const u = s ? users.find((row) => row.id === Number(s.user_id)) : null;
      return new Response(JSON.stringify(s && u ? [{ csrf_token: s.csrf_token, expires_at: s.expires_at, user: u }] : []), { status: 200 });
    }

    if (url.includes('/rest/v1/users') && method === 'POST') {
      if ('goal_target' in body || 'document_number' in body || 'phone' in body || 'campaign_id' in body) {
        return new Response(JSON.stringify({ code: '42703', message: 'column "campaign_id" of relation "users" does not exist' }), { status: 400 });
      }
      const created = {
        id: nextId++,
        display_name: body.display_name,
        username: body.username,
        role: body.role,
        password_hash: body.password_hash,
        must_change_password: body.must_change_password,
        municipality_id: body.municipality_id ?? null,
        coordinator_id: body.coordinator_id ?? null,
        blocked: false,
      };
      users.push(created);
      return new Response(JSON.stringify([created]), { status: 201 });
    }

    if (url.includes('/rest/v1/users') && method === 'PATCH') {
      if ('goal_target' in body || 'document_number' in body || 'phone' in body || 'campaign_id' in body) {
        return new Response(JSON.stringify({ code: '42703', message: 'column "campaign_id" of relation "users" does not exist' }), { status: 400 });
      }
      const idMatch = url.match(/id=eq\.(\d+)/);
      const uid = idMatch ? Number(idMatch[1]) : 0;
      const target = users.find((u) => u.id === uid);
      if (target) Object.assign(target, body);
      return new Response(null, { status: 204 });
    }

    if (url.includes('/rest/v1/users') && method === 'GET') {
      if (url.includes('document_number') || url.includes('goal_target') || url.includes('campaign_id')) {
        return new Response(JSON.stringify({ code: '42703', message: 'column users.campaign_id does not exist' }), { status: 400 });
      }
      const idMatch = url.match(/id=eq\.(\d+)/);
      if (idMatch) {
        const u = users.find((row) => row.id === Number(idMatch[1]));
        return new Response(JSON.stringify(u ? [u] : []), { status: 200 });
      }
      const roleMatch = url.match(/role=eq\.([a-z_]+)/);
      if (roleMatch) {
        return new Response(JSON.stringify(users.filter((u) => u.role === roleMatch[1])), { status: 200 });
      }
      return new Response(JSON.stringify(users), { status: 200 });
    }

    return new Response(JSON.stringify([]), { status: 200 });
  };

  const store = createSupabaseRestStore({
    url: 'https://example.supabase.co',
    secretKey: 'sb_secret_test',
    fetchImpl: fakeFetch,
  });

  const created = await store.createUser({
    displayName: 'Ober Osorio',
    username: 'ober.lider',
    role: 'leader',
    passwordHash: 'hash',
    campaignId: 7,
    documentNumber: '102030',
    phone: '3001112233',
    goalTarget: 0,
  });
  assert.equal(created.campaignId, 7);
  assert.equal(created.documentNumber, '102030');
  assert.equal(created.phone, '3001112233');
  assert.equal(created.goalTarget, 0);

  const updated = await store.updateTeamMember(created.id, {
    displayName: created.displayName,
    username: created.username,
    coordinatorId: null,
    documentNumber: created.documentNumber,
    phone: created.phone,
    goalTarget: 120,
  });
  assert.equal(updated.goalTarget, 120);
  assert.equal(updated.campaignId, 7);

  const list = await store.listTeam();
  assert.equal(list[0].goalTarget, 120);
  assert.equal(list[0].campaignId, 7);
  const sysAccounts = await store.listSystemAccounts();
  assert.equal(sysAccounts[0].campaignId, 7);
  const acc = await store.getAccountState('leader');
  assert.equal(acc.goalTarget, 120);
  const byId = await store.findUserById(created.id);
  assert.equal(byId.goal_target, 120);
  assert.equal(byId.campaign_id, 7);

  await store.createSession({ tokenHash: 'tok1', userId: created.id, csrfToken: 'csrf1', expiresAt: Date.now() + 60000 });
  const sess = await store.getSessionRow('tok1');
  assert.equal(sess.goal_target, 120);
  assert.equal(sess.campaign_id, 7);
});
