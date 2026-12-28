import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { createApp } from '../lib/app.mjs';
import { makePasswordHash } from '../lib/app-core.mjs';

const TOTAL_USERS = 1000;
const LOGIN_BURST_USERS = 100;
const SHARED_IP_USERS = 25;
const USER_PASSWORD = 'LoadUserPass123!';
const SHARED_IP = '198.51.100.250';

const USER_AGENTS = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 13; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
];

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function personaIp(index) {
  const prefixes = ['198.51.100', '198.51.101', '203.0.113', '192.0.2'];
  const prefix = prefixes[Math.floor(index / 245) % prefixes.length];
  const host = (index % 245) + 1;
  return `${prefix}.${host}`;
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

function seedLoadDatabase(db) {
  const passwordHash = makePasswordHash(USER_PASSWORD);
  const now = Date.now();
  const expiresAt = now + 12 * 60 * 60 * 1000;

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

  const campaigns = [];
  const deptNames = ['Córdoba', 'Antioquia', 'Bolívar', 'Sucre', 'Atlántico'];
  const muniNames = ['Cotorra', 'Montería', 'Lorica', 'Cereté', 'Sahagún'];

  for (let c = 0; c < 5; c += 1) {
    const campRes = insertCampaign.run(`Campaña Carga ${c + 1}`, `Candidato ${c + 1}`, `900000${c + 1}`, `300000000${c + 1}`, deptNames[c]);
    const campId = Number(campRes.lastInsertRowid);
    const muniRes = insertMuni.run(muniNames[c]);
    const muniId = Number(muniRes.lastInsertRowid);
    const locRes = insertLoc.run(muniId, `Barrio Central ${c + 1}`, 'barrio');
    const locId = Number(locRes.lastInsertRowid);
    const stationName = `IE Central ${c + 1}`;
    const stRes = insertStation.run(campId, muniId, stationName, 25);
    const stationId = Number(stRes.lastInsertRowid);
    campaigns.push({ campId, muniId, locId, stationId, stationName, coords: [] });
  }

  const users = [];
  let seq = 0;
  const pushUser = ({ camp, role, coordinatorId = null, preseedSession }) => {
    seq += 1;
    const username = `${role.slice(0, 4)}.u${seq}`;
    const displayName = `${role} ${seq}`;
    const doc = `${10000000 + seq}`;
    const phone = `310${String(seq).padStart(7, '0')}`;
    const goal = role === 'leader' ? 30 : (role === 'coordinator' ? 300 : 1000);
    const userRes = insertUser.run(displayName, username, role, passwordHash, camp.muniId, coordinatorId, camp.campId, doc, phone, goal);
    const id = Number(userRes.lastInsertRowid);
    const ip = personaIp(seq - 1);
    const userAgent = USER_AGENTS[(seq - 1) % USER_AGENTS.length];
    let cookie = '';
    let csrf = '';
    if (preseedSession) {
      const token = randomBytes(24).toString('base64url');
      csrf = randomBytes(18).toString('base64url');
      insertSession.run(sha256(token), id, csrf, expiresAt, now, now, sha256(userAgent.trim().toLowerCase()), ipPrefixOf(ip));
      cookie = `red_session=${encodeURIComponent(token)}`;
    }
    const u = {
      id,
      username,
      role,
      campaignId: camp.campId,
      municipalityId: camp.muniId,
      localityId: camp.locId,
      stationName: camp.stationName,
      ip,
      userAgent,
      device: deviceLabel(userAgent),
      cookie,
      csrf,
    };
    users.push(u);
    return u;
  };

  // Users 1..100: no pre-seeded session -> Phase 2 real scrypt logins
  // Layout across 5 campaigns (total = 1,000 users):
  //   5 candidates + 5 chiefs + 90 coordinators + 800 leaders + 100 witnesses = 1,000
  for (let c = 0; c < 5; c += 1) {
    const camp = campaigns[c];
    pushUser({ camp, role: 'candidate', preseedSession: false });
    pushUser({ camp, role: 'chief', preseedSession: false });
    for (let k = 0; k < 18; k += 1) {
      const coord = pushUser({ camp, role: 'coordinator', preseedSession: seq >= LOGIN_BURST_USERS });
      insertCoordMuni.run(coord.id, camp.muniId);
      camp.coords.push(coord);
    }
  }
  for (let c = 0; c < 5; c += 1) {
    const camp = campaigns[c];
    for (let l = 0; l < 160; l += 1) {
      const coord = camp.coords[l % camp.coords.length];
      const leader = pushUser({ camp, role: 'leader', coordinatorId: coord.id, preseedSession: true });
      insertLeaderLoc.run(leader.id, camp.locId);
    }
    for (let w = 0; w < 20; w += 1) {
      const witness = pushUser({ camp, role: 'witness', preseedSession: true });
      insertWitness.run(camp.campId, witness.id, camp.stationId, camp.muniId, camp.stationName, String((w % 20) + 1));
    }
  }

  db.exec('COMMIT;');
  return { users, campaigns };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-load1000-'));
  const dbPath = join(dir, 'load1000.sqlite');
  const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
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
    // Keep default rate limits so we measure real limiter behavior too
  });

  let peakMem = memorySnapshot();
  const samplePeak = () => {
    const cur = memorySnapshot();
    if (cur.rssMB > peakMem.rssMB) peakMem.rssMB = cur.rssMB;
    if (cur.heapUsedMB > peakMem.heapUsedMB) peakMem.heapUsedMB = cur.heapUsedMB;
  };
  const memTimer = setInterval(samplePeak, 250);

  try {
    await app.ready;
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    const seedStart = performance.now();
    const { users } = seedLoadDatabase(app.db);
    const seedMs = performance.now() - seedStart;
    const memAfterSeed = memorySnapshot();

    const byRole = users.reduce((acc, u) => { acc[u.role] = (acc[u.role] || 0) + 1; return acc; }, {});
    const byDevice = users.reduce((acc, u) => { acc[u.device] = (acc[u.device] || 0) + 1; return acc; }, {});

    // Phase 1: Public traffic (1,000 users -> GET /api/health + GET /, concurrency 100)
    const p1Bucket = createStatsBucket();
    const p1Health = createStatsBucket();
    const p1Root = createStatsBucket();
    const p1Start = performance.now();
    await runPool(users, 100, async (u) => {
      const headers = { 'X-Forwarded-For': u.ip, 'User-Agent': u.userAgent };
      const r1 = await httpCall(agent, port, { method: 'GET', path: '/api/health', headers });
      recordResult(p1Bucket, r1);
      recordResult(p1Health, r1);
      const r2 = await httpCall(agent, port, { method: 'GET', path: '/', headers });
      recordResult(p1Bucket, r2);
      recordResult(p1Root, r2);
    });
    const p1Ms = performance.now() - p1Start;
    samplePeak();

    // Phase 2: Real login burst (100 users without pre-seeded sessions, concurrency 50)
    const loginUsers = users.slice(0, LOGIN_BURST_USERS);
    const p2Bucket = createStatsBucket();
    const p2Start = performance.now();
    await runPool(loginUsers, 50, async (u) => {
      const r = await httpCall(agent, port, {
        method: 'POST',
        path: '/api/login',
        headers: {
          'X-Forwarded-For': u.ip,
          'User-Agent': u.userAgent,
        },
        body: { username: u.username, password: USER_PASSWORD },
      });
      recordResult(p2Bucket, r);
      if (r.status === 200) {
        const sc = r.headers['set-cookie'];
        const rawCookie = Array.isArray(sc) ? sc[0] : String(sc || '');
        if (rawCookie) u.cookie = rawCookie.split(';')[0];
        try {
          const parsed = JSON.parse(r.body);
          if (parsed?.csrf) u.csrf = parsed.csrf;
        } catch { /* noop */ }
      }
    });
    const p2Ms = performance.now() - p2Start;
    samplePeak();

    // Phase 3: 1,000 authenticated users operational workload (concurrency 100)
    const p3Total = createStatsBucket();
    const p3State = createStatsBucket();
    const p3Check = createStatsBucket();
    const p3Write = createStatsBucket();
    const p3Lookup = createStatsBucket();
    const p3Export = createStatsBucket();
    const exportSampleIds = new Set(users.filter((u) => u.role === 'candidate' || u.role === 'chief').map((u) => u.id));
    const p3Start = performance.now();
    await runPool(users, 100, async (u, idx) => {
      const headers = {
        'X-Forwarded-For': u.ip,
        'User-Agent': u.userAgent,
        Cookie: u.cookie,
      };
      const stRes = await httpCall(agent, port, { method: 'GET', path: '/api/state', headers });
      recordResult(p3Total, stRes);
      recordResult(p3State, stRes);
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
      recordResult(p3Total, chkRes);
      recordResult(p3Check, chkRes);

      if (u.role === 'witness') {
        const chk2 = await httpCall(agent, port, {
          method: 'GET',
          path: checkPath,
          headers: { ...headers, 'X-Red-Sync': 'background' },
        });
        recordResult(p3Total, chk2);
        recordResult(p3Check, chk2);
      } else {
        const doc = `88${String(u.campaignId).padStart(2, '0')}${String(idx + 1).padStart(4, '0')}`;
        const supRes = await httpCall(agent, port, {
          method: 'POST',
          path: '/api/supporters',
          headers: { ...headers, 'X-CSRF-Token': u.csrf },
          body: {
            documentNumber: doc,
            fullName: `Elector Prueba ${idx + 1}`,
            phone: `320${String(idx + 1).padStart(7, '0')}`,
            municipalityId: u.municipalityId,
            localityId: u.localityId,
            pollingPlace: u.stationName,
            pollingTable: String((idx % 20) + 1),
            acceptedSupport: true,
          },
        });
        recordResult(p3Total, supRes);
        recordResult(p3Write, supRes);

        const lookRes = await httpCall(agent, port, {
          method: 'POST',
          path: '/api/supporters/lookup',
          headers: { ...headers, 'X-CSRF-Token': u.csrf },
          body: { documentNumber: doc },
        });
        recordResult(p3Total, lookRes);
        recordResult(p3Lookup, lookRes);
      }

      if (exportSampleIds.has(u.id)) {
        const expRes = await httpCall(agent, port, {
          method: 'GET',
          path: '/api/reports/export?scope=supporters&format=csv',
          headers,
        });
        recordResult(p3Total, expRes);
        recordResult(p3Export, expRes);
      }
    });
    const p3Ms = performance.now() - p3Start;
    samplePeak();

    // Phase 4: Shared mobile/office NAT IP test (25 distinct users from same IP 198.51.100.250)
    const sharedUsers = users.slice(200, 200 + SHARED_IP_USERS);
    const p4Bucket = createStatsBucket();
    const p4Start = performance.now();
    await runPool(sharedUsers, 10, async (u, idx) => {
      const headers = {
        'X-Forwarded-For': SHARED_IP,
        'User-Agent': u.userAgent,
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
            documentNumber: `99${String(u.campaignId).padStart(2, '0')}${String(idx).padStart(2, '0')}${round}`,
            fullName: `NAT Elector ${idx} R${round}`,
            municipalityId: u.municipalityId,
            acceptedSupport: true,
          },
        }));
      }
    });
    const p4Ms = performance.now() - p4Start;
    samplePeak();

    const persistedSupporters = app.db.prepare('SELECT COUNT(*) AS n FROM supporters').get().n;
    const totalSessions = app.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    const memEnd = memorySnapshot();
    const allBuckets = [p1Bucket, p2Bucket, p3Total, p4Bucket];
    const total5xx = allBuckets.reduce((s, b) => s + b.err5xx, 0);
    const totalNetErr = allBuckets.reduce((s, b) => s + b.netErr, 0);
    const totalRequests = allBuckets.reduce((s, b) => s + b.latencies.length, 0);

    const report = {
      meta: {
        mode: 'local-sqlite-stateless-sse',
        totalUsers: users.length,
        campaigns: 5,
        byRole,
        byDevice,
        seedMs: Number(seedMs.toFixed(1)),
        totalRequests,
        totalDurationSec: Number(((p1Ms + p2Ms + p3Ms + p4Ms) / 1000).toFixed(2)),
        persistedSupporters,
        totalSessions,
      },
      memory: {
        afterSeed: memAfterSeed,
        peak: peakMem,
        end: memEnd,
      },
      eventLoopLagMs: {
        p50: Number((loopDelay.percentile(50) / 1e6).toFixed(2)),
        p95: Number((loopDelay.percentile(95) / 1e6).toFixed(2)),
        p99: Number((loopDelay.percentile(99) / 1e6).toFixed(2)),
        max: Number((loopDelay.max / 1e6).toFixed(2)),
      },
      phases: {
        phase1_public: {
          durationMs: Number(p1Ms.toFixed(1)),
          total: summarizeBucket(p1Bucket, p1Ms),
          health: summarizeBucket(p1Health, p1Ms),
          rootHtml: summarizeBucket(p1Root, p1Ms),
        },
        phase2_loginBurst100: {
          durationMs: Number(p2Ms.toFixed(1)),
          total: summarizeBucket(p2Bucket, p2Ms),
        },
        phase3_1000AuthUsers: {
          durationMs: Number(p3Ms.toFixed(1)),
          total: summarizeBucket(p3Total, p3Ms),
          getState: summarizeBucket(p3State, p3Ms),
          sessionCheck: summarizeBucket(p3Check, p3Ms),
          postSupporters: summarizeBucket(p3Write, p3Ms),
          postLookup: summarizeBucket(p3Lookup, p3Ms),
          exportCsv: summarizeBucket(p3Export, p3Ms),
        },
        phase4_sharedNatIp: {
          sharedIp: SHARED_IP,
          users: SHARED_IP_USERS,
          durationMs: Number(p4Ms.toFixed(1)),
          total: summarizeBucket(p4Bucket, p4Ms),
        },
      },
    };

    console.log(JSON.stringify(report, null, 2));
    if (total5xx > 0 || totalNetErr > 0) {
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
