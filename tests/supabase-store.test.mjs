import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseRestStore } from '../lib/store.mjs';
import { createApp } from '../lib/app.mjs';

test('createSupabaseRestStore escapes ILIKE wildcards and maps 23505 duplicates', async () => {
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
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
