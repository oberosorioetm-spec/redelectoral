import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { createApp } from '../lib/app.mjs';
import { makePasswordHash } from '../lib/app-core.mjs';

const TOTAL_USERS = 30_000;
const CAMPAIGNS_COUNT = 10;
const PUBLIC_CONCURRENCY = 200;
const AUTH_CONCURRENCY = 200;
const WRITE_SAMPLE_COUNT = 3_000;
const LOGIN_BURST_USERS = 100;
const SHARED_IP_USERS = 50;
const SHARED_IP = '198.51.100.250';
const USER_PASSWORD = 'LoadUserPass123!';

const USER_AGENTS = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 13; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
];

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function personaIp(index) {
  const b = Math.floor(index / 62000) % 250;
  const c = Math.floor(index / 250) % 248;
  const d = (index % 250) + 1;
  return `10.${b}.${c}.${d}`;
}

function ipPrefixOf(ip) {
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.0/24` : 'unknown';
}

function deviceLabel(ua) {
  if (ua.includes('iPhone')) return 'ios';
  if (ua.includes('Android')) return 'android';
  return 'desktop';
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function createStatsBucket() {
  return {
    latencies: [],
    ok2xx: 0,
    err4xx: 0,
    err429: 0,
    err5xx: 0,
    netErr: 0,
    bytes: 0,
    statusCodes: new Map(),
  };
}

function recordResult(bucket, res) {
  bucket.latencies.push(res.ms);
  bucket.bytes += res.bytes || 0;
  if (res.error) {
    bucket.netErr += 1;
    return;
  }
  bucket.statusCodes.set(res.status, (bucket.statusCodes.get(res.status) || 0) + 1);
  if (res.status >= 200 && res.status < 300) bucket.ok2xx += 1;
  else if (res.status === 429) bucket.err429 += 1;
  else if (res.status >= 400 && res.status < 500) bucket.err4xx += 1;
  else if (res.status >= 500) bucket.err5xx += 1;
}

function summarizeBucket(bucket, durationMs) {
  const sorted = [...bucket.latencies].sort((a, b) => a - b);
  const total = sorted.length;
  const rps = durationMs > 0 ? (total / (durationMs / 1000)) : 0;
  return {
    total,
    ok2xx: bucket.ok2xx,
    err4xx: bucket.err4xx,
    err429: bucket.err429,
    err5xx: bucket.err5xx,
    netErr: bucket.netErr,
    rps: Number(rps.toFixed(1)),
    minMs: Number((sorted[0] || 0).toFixed(1)),
    p50Ms: Number(percentile(sorted, 50).toFixed(1)),
    p95Ms: Number(percentile(sorted, 95).toFixed(1)),
    p99Ms: Number(percentile(sorted, 99).toFixed(1)),
    maxMs: Number((sorted[sorted.length - 1] || 0).toFixed(1)),
    mb: Number((bucket.bytes / (1024 * 1024)).toFixed(2)),
    statusCodes: Object.fromEntries(bucket.statusCodes.entries()),
  };
}

function memorySnapshot() {
  const m = process.memoryUsage();
  return {
    rssMB: Number((m.rss / (1024 * 1024)).toFixed(1)),
    heapUsedMB: Number((m.heapUsed / (1024 * 1024)).toFixed(1)),
  };
}

function httpCall(agent, port, { method = 'GET', path = '/', headers = {}, body = null }) {
  return new Promise((resolve) => {
    const start = performance.now();
    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const finalHeaders = {
      Host: `127.0.0.1:${port}`,
      ...headers,
    };
    if (payload !== null && !finalHeaders['Content-Type']) {
      finalHeaders['Content-Type'] = 'application/json';
      finalHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      method,
      path,
      agent,
      headers: finalHeaders,
      timeout: 30_000,
    }, (res) => {
      const chunks = [];
      let bytes = 0;
      res.on('data', (chunk) => {
        bytes += chunk.length;
        chunks.push(chunk);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          body: text,
          bytes,
          ms: performance.now() - start,
          error: null,
        });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('ETIMEDOUT'));
    });
    req.on('error', (err) => {
      resolve({
        status: 0,
        headers: {},
        body: '',
        bytes: 0,
        ms: performance.now() - start,
        error: err.code || err.message,
      });
    });
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function runPool(items, concurrency, fn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

function seed30kDatabase(db) {
  const passwordHash = makePasswordHash(USER_PASSWORD);
  const now = Date.now();
  const expiresAt = now + 12 * 60 * 60 * 1000;
  const uaHashes = USER_AGENTS.map((ua) => sha256(ua.trim().toLowerCase()));

  db.exec('BEGIN;');
  const insertCampaign = db.prepare(`
    INSERT INTO campaigns (name, candidate_name, candidate_document, candidate_phone, scope_type, department, status)
    VALUES (?, ?, ?, ?, 'department', ?, 'active')
  `);
  const insertMuni = db.prepare('INSERT INTO municipalities (name) VALUES (?)');
  const insertLoc = db.prepare('INSERT INTO localities (municipality_id, name, kind) VALUES (?, ?, ?)');
  const insertStation = db.prepare(`
    INSERT INTO polling_stations (campaign_id, municipality_id, name, tables_count)
    VALUES (?, ?, ?, ?)
  `);
  const insertUser = db.prepare(`
    INSERT INTO users (display_name, username, role, password_hash, blocked, must_change_password, municipality_id, coordinator_id, campaign_id, document_number, phone, goal_target)
    VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
  `);
  const insertCoordMuni = db.prepare('INSERT OR IGNORE INTO coordinator_municipalities (coordinator_id, municipality_id) VALUES (?, ?)');
  const insertLeaderLoc = db.prepare('INSERT OR IGNORE INTO leader_localities (leader_id, locality_id) VALUES (?, ?)');
  const insertWitness = db.prepare(`
    INSERT INTO witness_assignments (campaign_id, witness_user_id, station_id, municipality_id, polling_place, polling_table, attendance_status, active)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', 1)
  `);
  const insertSession = db.prepare(`
    INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, last_seen_at, reauth_at, ua_hash, ip_prefix, mfa_verified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
  `);

  const depts = ['Córdoba', 'Antioquia', 'Bolívar', 'Sucre', 'Atlántico', 'Magdalena', 'Cesar', 'Santander', 'Cundinamarca', 'Valle'];
  const munis = ['Cotorra', 'Montería', 'Lorica', 'Cereté', 'Sahagún', 'Sincelejo', 'Corozal', 'Turbaco', 'Malambo', 'Soledad'];
  const campaigns = [];
  for (let c = 0; c < CAMPAIGNS_COUNT; c += 1) {
    const campId = Number(insertCampaign.run(`Campaña 30K ${c + 1}`, `Candidato ${c + 1}`, `90000${c + 1}`, `30000000${c + 10}`, depts[c]).lastInsertRowid);
    const muniId = Number(insertMuni.run(munis[c]).lastInsertRowid);
    const locId = Number(insertLoc.run(muniId, `Barrio Central ${c + 1}`, 'barrio').lastInsertRowid);
    const stationName = `IE Central ${c + 1}`;
    const stationId = Number(insertStation.run(campId, muniId, stationName, 50).lastInsertRowid);
    campaigns.push({ campId, muniId, locId, stationId, stationName, coordIds: [] });
  }

  const users = new Array(TOTAL_USERS);
  const byRole = { candidate: 0, chief: 0, coordinator: 0, leader: 0, witness: 0 };
  const byDevice = { ios: 0, android: 0, desktop: 0 };
  let seq = 0;

  const pushUser = (camp, role, coordinatorId = null) => {
    const idx = seq;
    seq += 1;
    const username = `${role.slice(0, 4)}.u${seq}`;
    const id = Number(insertUser.run(`${role} ${seq}`, username, role, passwordHash, camp.muniId, coordinatorId, camp.campId, `${20000000 + seq}`, `310${String(seq).padStart(7, '0')}`, role === 'leader' ? 30 : 300).lastInsertRowid);
    const ip = personaIp(idx);
    const uaIdx = idx % USER_AGENTS.length;
    const token = randomBytes(16).toString('base64url');
    const csrf = randomBytes(12).toString('base64url');
    insertSession.run(sha256(token), id, csrf, expiresAt, now, now, uaHashes[uaIdx], ipPrefixOf(ip));
    byRole[role] += 1;
    byDevice[deviceLabel(USER_AGENTS[uaIdx])] += 1;
    users[idx] = {
      id,
      username,
      role,
      campaignId: camp.campId,
      municipalityId: camp.muniId,
      localityId: camp.locId,
      stationName: camp.stationName,
      ip,
      uaIdx,
      cookie: `red_session=${token}`,
      csrf,
    };
    return id;
  };

  // Per campaign (x10 = 30,000 exact):
  //   1 candidate + 1 chief + 28 coordinators + 2,470 leaders + 500 witnesses = 3,000 users/campaign
  for (let c = 0; c < CAMPAIGNS_COUNT; c += 1) {
    const camp = campaigns[c];
    pushUser(camp, 'candidate');
    pushUser(camp, 'chief');
    for (let k = 0; k < 28; k += 1) {
      const cid = pushUser(camp, 'coordinator');
      insertCoordMuni.run(cid, camp.muniId);
      camp.coordIds.push(cid);
    }
    for (let l = 0; l < 2470; l += 1) {
      const lid = pushUser(camp, 'leader', camp.coordIds[l % camp.coordIds.length]);
      insertLeaderLoc.run(lid, camp.locId);
    }
    for (let w = 0; w < 500; w += 1) {
      const wid = pushUser(camp, 'witness');
      insertWitness.run(camp.campId, wid, camp.stationId, camp.muniId, camp.stationName, String((w % 50) + 1));
    }
  }

  db.exec('COMMIT;');
  return { users, byRole, byDevice };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-load30k-'));
  const dbPath = join(dir, 'load30k.sqlite');
  const agent = new http.Agent({ keepAlive: true, maxSockets: 384 });
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();

  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    enforceHttps: false,
    trustProxy: '1',
    quiet: true,
    statelessSse: true,
    enableSseHeartbeat: false,
    enablePruneTimer: false,
  });

  let peakMem = memorySnapshot();
  const samplePeak = () => {
    const cur = memorySnapshot();
    if (cur.rssMB > peakMem.rssMB) peakMem.rssMB = cur.rssMB;
    if (cur.heapUsedMB > peakMem.heapUsedMB) peakMem.heapUsedMB = cur.heapUsedMB;
  };
  const memTimer = setInterval(samplePeak, 300);

  try {
    await app.ready;
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();

    const seedStart = performance.now();
    const { users, byRole, byDevice } = seed30kDatabase(app.db);
    const seedMs = performance.now() - seedStart;
    process.stderr.write(`[seed] done in ${(seedMs / 1000).toFixed(2)}s\n`);
    const memAfterSeed = memorySnapshot();

    // Phase 1: 30,000 users public traffic (GET /api/health + GET / = 60,000 requests)
    const p1Total = createStatsBucket();
    const p1Start = performance.now();
    await runPool(users, PUBLIC_CONCURRENCY, async (u) => {
      const headers = { 'X-Forwarded-For': u.ip, 'User-Agent': USER_AGENTS[u.uaIdx] };
      recordResult(p1Total, await httpCall(agent, port, { method: 'GET', path: '/api/health', headers }));
      recordResult(p1Total, await httpCall(agent, port, { method: 'GET', path: '/', headers }));
    });
    const p1Ms = performance.now() - p1Start;
    process.stderr.write(`[phase1] 60k public done in ${(p1Ms / 1000).toFixed(2)}s\n`);
    samplePeak();

    // Phase 2: All 30,000 authenticated users operational workload
    //   Every user: GET /api/state + GET /api/session/check?since=<sig>
    //   3,000 sampled leaders: POST /api/supporters + POST /api/supporters/lookup
    //   10 candidates: GET /api/reports/export?scope=supporters&format=csv
    const p2Total = createStatsBucket();
    const p2State = createStatsBucket();
    const p2Check = createStatsBucket();
    const p2Write = createStatsBucket();
    const p2Lookup = createStatsBucket();
    const p2Export = createStatsBucket();

    const leaderIndices = new Set();
    for (let i = 0; i < users.length && leaderIndices.size < WRITE_SAMPLE_COUNT; i += 10) {
      if (users[i].role === 'leader') leaderIndices.add(i);
    }
    if (leaderIndices.size < WRITE_SAMPLE_COUNT) {
      for (let i = 0; i < users.length && leaderIndices.size < WRITE_SAMPLE_COUNT; i += 1) {
        if (users[i].role === 'leader') leaderIndices.add(i);
      }
    }

    const p2Start = performance.now();
    await runPool(users, AUTH_CONCURRENCY, async (u, idx) => {
      const headers = {
        'X-Forwarded-For': u.ip,
        'User-Agent': USER_AGENTS[u.uaIdx],
        Cookie: u.cookie,
      };
      const stRes = await httpCall(agent, port, { method: 'GET', path: '/api/state', headers });
      recordResult(p2Total, stRes);
      recordResult(p2State, stRes);
      let sig = '';
      if (stRes.status === 200) {
        try { sig = JSON.parse(stRes.body)?.syncSignature || ''; } catch { /* noop */ }
      }

      const checkPath = sig ? `/api/session/check?since=${encodeURIComponent(sig)}` : '/api/session/check';
      const chkRes = await httpCall(agent, port, {
        method: 'GET',
        path: checkPath,
        headers: { ...headers, 'X-Red-Sync': 'background' },
      });
      recordResult(p2Total, chkRes);
      recordResult(p2Check, chkRes);

      if (leaderIndices.has(idx)) {
        const doc = `77${String(u.campaignId).padStart(2, '0')}${String(idx).padStart(5, '0')}`;
        const supRes = await httpCall(agent, port, {
          method: 'POST',
          path: '/api/supporters',
          headers: { ...headers, 'X-CSRF-Token': u.csrf },
          body: {
            documentNumber: doc,
            fullName: `Elector 30K ${idx}`,
            phone: `320${String(idx).padStart(7, '0')}`,
            municipalityId: u.municipalityId,
            localityId: u.localityId,
            pollingPlace: u.stationName,
            pollingTable: String((idx % 50) + 1),
            acceptedSupport: true,
          },
        });
        recordResult(p2Total, supRes);
        recordResult(p2Write, supRes);

        const lookRes = await httpCall(agent, port, {
          method: 'POST',
          path: '/api/supporters/lookup',
          headers: { ...headers, 'X-CSRF-Token': u.csrf },
          body: { documentNumber: doc },
        });
        recordResult(p2Total, lookRes);
        recordResult(p2Lookup, lookRes);
      }

      if (u.role === 'candidate') {
        const expRes = await httpCall(agent, port, {
          method: 'GET',
          path: '/api/reports/export?scope=supporters&format=csv',
          headers,
        });
        recordResult(p2Total, expRes);
        recordResult(p2Export, expRes);
      }
    });
    const p2Ms = performance.now() - p2Start;
    process.stderr.write(`[phase2] 30k auth done in ${(p2Ms / 1000).toFixed(2)}s\n`);
    samplePeak();

    // Phase 3: Real scrypt login burst (100 users on a 30,000-user DB)
    const loginUsers = users.slice(0, LOGIN_BURST_USERS);
    const p3Bucket = createStatsBucket();
    const p3Start = performance.now();
    await runPool(loginUsers, 50, async (u) => {
      const r = await httpCall(agent, port, {
        method: 'POST',
        path: '/api/login',
        headers: { 'X-Forwarded-For': u.ip, 'User-Agent': USER_AGENTS[u.uaIdx] },
        body: { username: u.username, password: USER_PASSWORD },
      });
      recordResult(p3Bucket, r);
    });
    const p3Ms = performance.now() - p3Start;
    process.stderr.write(`[phase3] 100 logins done in ${(p3Ms / 1000).toFixed(2)}s\n`);
    samplePeak();

    // Phase 4: Shared mobile/office NAT IP (50 authenticated leaders from same IP, 300 req)
    const natUsers = users.filter((u) => u.role === 'leader').slice(5000, 5000 + SHARED_IP_USERS);
    const p4Bucket = createStatsBucket();
    const p4Start = performance.now();
    await runPool(natUsers, 20, async (u, idx) => {
      const headers = {
        'X-Forwarded-For': SHARED_IP,
        'User-Agent': USER_AGENTS[u.uaIdx],
        Cookie: u.cookie,
      };
      for (let round = 0; round < 2; round += 1) {
        recordResult(p4Bucket, await httpCall(agent, port, { method: 'GET', path: '/api/state', headers }));
        recordResult(p4Bucket, await httpCall(agent, port, {
          method: 'GET',
          path: '/api/session/check',
          headers: { ...headers, 'X-Red-Sync': 'background' },
        }));
        recordResult(p4Bucket, await httpCall(agent, port, {
          method: 'POST',
          path: '/api/supporters',
          headers: { ...headers, 'X-CSRF-Token': u.csrf },
          body: {
            documentNumber: `98${String(u.campaignId).padStart(2, '0')}${String(idx).padStart(3, '0')}${round}`,
            fullName: `NAT30K ${idx} R${round}`,
            municipalityId: u.municipalityId,
            acceptedSupport: true,
          },
        }));
      }
    });
    const p4Ms = performance.now() - p4Start;
    process.stderr.write(`[phase4] NAT 50 users done in ${(p4Ms / 1000).toFixed(2)}s\n`);
    samplePeak();

    const persistedSupporters = app.db.prepare('SELECT COUNT(*) AS n FROM supporters').get().n;
    const totalSessions = app.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    const memEnd = memorySnapshot();
    const allBuckets = [p1Total, p2Total, p3Bucket, p4Bucket];
    const total5xx = allBuckets.reduce((s, b) => s + b.err5xx, 0);
    const total429 = allBuckets.reduce((s, b) => s + b.err429, 0);
    const totalNetErr = allBuckets.reduce((s, b) => s + b.netErr, 0);
    const totalRequests = allBuckets.reduce((s, b) => s + b.latencies.length, 0);

    const report = {
      meta: {
        mode: 'local-sqlite-stateless-sse',
        totalUsers: users.length,
        campaigns: CAMPAIGNS_COUNT,
        byRole,
        byDevice,
        seedMs: Number(seedMs.toFixed(1)),
        totalRequests,
        totalDurationSec: Number(((p1Ms + p2Ms + p3Ms + p4Ms) / 1000).toFixed(2)),
        overallRps: Number((totalRequests / ((p1Ms + p2Ms + p3Ms + p4Ms) / 1000)).toFixed(1)),
        persistedSupporters,
        totalSessions,
      },
      memory: { afterSeed: memAfterSeed, peak: peakMem, end: memEnd },
      eventLoopLagMs: {
        p50: Number((loopDelay.percentile(50) / 1e6).toFixed(2)),
        p95: Number((loopDelay.percentile(95) / 1e6).toFixed(2)),
        p99: Number((loopDelay.percentile(99) / 1e6).toFixed(2)),
        max: Number((loopDelay.max / 1e6).toFixed(2)),
      },
      phases: {
        phase1_public60k: {
          durationMs: Number(p1Ms.toFixed(1)),
          total: summarizeBucket(p1Total, p1Ms),
        },
        phase2_30kAuthUsers: {
          durationMs: Number(p2Ms.toFixed(1)),
          total: summarizeBucket(p2Total, p2Ms),
          getState: summarizeBucket(p2State, p2Ms),
          sessionCheck: summarizeBucket(p2Check, p2Ms),
          postSupporters: summarizeBucket(p2Write, p2Ms),
          postLookup: summarizeBucket(p2Lookup, p2Ms),
          exportCsv: summarizeBucket(p2Export, p2Ms),
        },
        phase3_loginBurst100: {
          durationMs: Number(p3Ms.toFixed(1)),
          total: summarizeBucket(p3Bucket, p3Ms),
        },
        phase4_sharedNat50Users: {
          sharedIp: SHARED_IP,
          users: SHARED_IP_USERS,
          durationMs: Number(p4Ms.toFixed(1)),
          total: summarizeBucket(p4Bucket, p4Ms),
        },
      },
    };

    console.log(JSON.stringify(report, null, 2));
    if (total5xx > 0 || totalNetErr > 0 || total429 > 0) {
      process.exitCode = 1;
    }
  } finally {
    clearInterval(memTimer);
    loopDelay.disable();
    agent.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
