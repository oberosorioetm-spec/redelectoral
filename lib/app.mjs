import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const derivePassword = (password, salt) => scryptSync(password, salt, 64).toString('hex');
export const makePasswordHash = (password) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${derivePassword(password, salt)}`;
};
export const verifyPassword = (password, stored) => {
  const [salt, expectedHex] = String(stored || '').split(':');
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(derivePassword(password, salt), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};

const cookieName = 'red_session';
const sessionHours = 12;
const TEAM_ROLES = new Set(['coordinator', 'leader', 'witness']);
const LOCALITY_KINDS = new Set(['barrio', 'vereda']);

const parseCookies = (header = '') => Object.fromEntries(header.split(';').map((part) => {
  const index = part.indexOf('=');
  return index < 0 ? ['', ''] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
}));
const tokenDigest = (token) => createHash('sha256').update(token).digest('hex');

const sendJson = (res, status, value, extraHeaders = {}) => {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
};
const fail = (res, status, message) => sendJson(res, status, { error: message });

const readJson = (req) => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 32_768) {
      reject(Object.assign(new Error('La solicitud es demasiado grande.'), { status: 413 }));
      req.destroy();
    }
  });
  req.on('end', () => {
    try { resolve(body ? JSON.parse(body) : {}); }
    catch { reject(Object.assign(new Error('No se pudo leer la solicitud.'), { status: 400 })); }
  });
  req.on('error', reject);
});

const validateUsername = (value) => {
  const username = String(value || '').trim();
  return /^[a-zA-Z0-9._-]{3,40}$/.test(username) ? username : null;
};
const validatePassword = (value) => typeof value === 'string' && value.length >= 12 && value.length <= 128;
const validateName = (value) => {
  const name = String(value || '').trim();
  return name.length >= 2 && name.length <= 80 ? name : null;
};
const toPositiveInt = (value) => {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
};

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function initDatabase(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL,
      scope_type TEXT NOT NULL CHECK (scope_type IN ('department', 'municipality')),
      department TEXT NOT NULL,
      municipality TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS municipalities (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS localities (
      id INTEGER PRIMARY KEY,
      municipality_id INTEGER NOT NULL REFERENCES municipalities(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('barrio', 'vereda')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (municipality_id, name COLLATE NOCASE)
    );
  `);

  const existingUsers = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`).get();
  if (!existingUsers) {
    db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        display_name TEXT NOT NULL,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        role TEXT NOT NULL CHECK (role IN ('global_admin', 'candidate', 'chief', 'coordinator', 'leader', 'witness')),
        password_hash TEXT NOT NULL,
        blocked INTEGER NOT NULL DEFAULT 0,
        must_change_password INTEGER NOT NULL DEFAULT 0,
        municipality_id INTEGER REFERENCES municipalities(id) ON DELETE SET NULL,
        coordinator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_candidate ON users(role) WHERE role = 'candidate';
      CREATE UNIQUE INDEX IF NOT EXISTS one_chief ON users(role) WHERE role = 'chief';
    `);
  } else if (!existingUsers.sql.includes("'coordinator'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN;');
    try {
      db.exec(`
        CREATE TABLE users_new (
          id INTEGER PRIMARY KEY,
          display_name TEXT NOT NULL,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          role TEXT NOT NULL CHECK (role IN ('global_admin', 'candidate', 'chief', 'coordinator', 'leader', 'witness')),
          password_hash TEXT NOT NULL,
          blocked INTEGER NOT NULL DEFAULT 0,
          must_change_password INTEGER NOT NULL DEFAULT 0,
          municipality_id INTEGER REFERENCES municipalities(id) ON DELETE SET NULL,
          coordinator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO users_new (id, display_name, username, role, password_hash, blocked, must_change_password, created_at)
        SELECT id, display_name, username, role, password_hash, blocked, must_change_password, created_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
        CREATE UNIQUE INDEX IF NOT EXISTS one_candidate ON users(role) WHERE role = 'candidate';
        CREATE UNIQUE INDEX IF NOT EXISTS one_chief ON users(role) WHERE role = 'chief';
      `);
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leader_localities (
      leader_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      locality_id INTEGER NOT NULL REFERENCES localities(id) ON DELETE CASCADE,
      PRIMARY KEY (leader_id, locality_id)
    );
  `);

  // Ensure municipality-scoped legacy campaign has its single municipality seeded
  const existingCampaign = db.prepare('SELECT scope_type, municipality FROM campaigns WHERE id = 1').get();
  if (existingCampaign?.scope_type === 'municipality' && existingCampaign.municipality) {
    db.prepare('INSERT OR IGNORE INTO municipalities (name) VALUES (?)').run(existingCampaign.municipality);
  }
}

export function createApp({
  rootDir = dirname(import.meta.dirname),
  dbPath = process.env.RED_ELECTORAL_DB || join(dirname(import.meta.dirname), '.data', 'campaign.sqlite'),
  adminUser = process.env.RED_GLOBAL_ADMIN_USER || 'admin',
  adminPassword = process.env.RED_GLOBAL_ADMIN_PASSWORD || '',
  quiet = false,
} = {}) {
  const publicDir = join(rootDir, 'public');
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  initDatabase(db);

  const bootstrapAdmin = db.prepare('SELECT id FROM users WHERE role = ?').get('global_admin');
  if (!bootstrapAdmin) {
    const username = adminUser.trim();
    const password = adminPassword || randomBytes(18).toString('base64url');
    db.prepare('INSERT INTO users (display_name, username, role, password_hash) VALUES (?, ?, ?, ?)')
      .run('Admin global', username, 'global_admin', makePasswordHash(password));
    if (!adminPassword && !quiet) {
      console.log(`\nAdmin global inicial — usuario: ${username}\nContraseña temporal: ${password}\nGuárdala ahora; solo se muestra al crear la instalación.\n`);
    }
  }

  const safeUser = (user) => ({
    id: user.id,
    displayName: user.display_name,
    username: user.username,
    role: user.role,
    mustChangePassword: Boolean(user.must_change_password),
  });

  function getSession(req) {
    const token = parseCookies(req.headers.cookie)[cookieName];
    if (!token) return null;
    const row = db.prepare(`SELECT s.csrf_token, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(tokenDigest(token));
    if (!row || row.expires_at < Date.now() || row.blocked) {
      if (row) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenDigest(token));
      return null;
    }
    return { token, csrf: row.csrf_token, user: row };
  }

  function requireSession(req, res, roles = null, allowPasswordChange = false) {
    const session = getSession(req);
    if (!session) { fail(res, 401, 'Inicia sesión para continuar.'); return null; }
    if (session.user.must_change_password && !allowPasswordChange) { fail(res, 428, 'Cambia tu contraseña temporal para continuar.'); return null; }
    if (roles && !roles.includes(session.user.role)) { fail(res, 403, 'Tu cuenta no tiene permiso para esta acción.'); return null; }
    if (req.headers['x-csrf-token'] !== session.csrf) { fail(res, 403, 'Actualiza la página e inténtalo de nuevo.'); return null; }
    return session;
  }

  const campaignState = () => db.prepare('SELECT name, scope_type, department, municipality FROM campaigns WHERE id = 1').get() || null;
  const accountState = (role) => {
    const user = db.prepare('SELECT id, display_name, username, blocked, must_change_password FROM users WHERE role = ?').get(role);
    return user ? { ...user, blocked: Boolean(user.blocked), mustChangePassword: Boolean(user.must_change_password) } : null;
  };

  const listMunicipalities = () => db.prepare('SELECT id, name FROM municipalities ORDER BY name COLLATE NOCASE').all();
  const listLocalities = (municipalityId = null) => (
    municipalityId
      ? db.prepare('SELECT l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind FROM localities l JOIN municipalities m ON m.id = l.municipality_id WHERE l.municipality_id = ? ORDER BY l.name COLLATE NOCASE').all(municipalityId)
      : db.prepare('SELECT l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind FROM localities l JOIN municipalities m ON m.id = l.municipality_id ORDER BY m.name COLLATE NOCASE, l.name COLLATE NOCASE').all()
  );

  const getLeaderLocalities = (leaderId) => db.prepare(`
    SELECT l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind
    FROM leader_localities ll
    JOIN localities l ON l.id = ll.locality_id
    JOIN municipalities m ON m.id = l.municipality_id
    WHERE ll.leader_id = ?
    ORDER BY l.name COLLATE NOCASE
  `).all(leaderId);

  const formatMember = (row) => ({
    id: row.id,
    displayName: row.display_name,
    username: row.username,
    role: row.role,
    blocked: Boolean(row.blocked),
    mustChangePassword: Boolean(row.must_change_password),
    municipalityId: row.municipality_id || null,
    municipalityName: row.municipality_name || null,
    coordinatorId: row.coordinator_id || null,
    coordinatorName: row.coordinator_name || null,
    localities: row.role === 'leader' ? getLeaderLocalities(row.id) : [],
  });

  const getMemberById = (id) => {
    const row = db.prepare(`
      SELECT u.*, m.name AS municipality_name, c.display_name AS coordinator_name
      FROM users u
      LEFT JOIN municipalities m ON m.id = u.municipality_id
      LEFT JOIN users c ON c.id = u.coordinator_id
      WHERE u.id = ?
    `).get(id);
    return row ? formatMember(row) : null;
  };

  const listTeam = () => db.prepare(`
    SELECT u.*, m.name AS municipality_name, c.display_name AS coordinator_name
    FROM users u
    LEFT JOIN municipalities m ON m.id = u.municipality_id
    LEFT JOIN users c ON c.id = u.coordinator_id
    WHERE u.role IN ('coordinator', 'leader', 'witness')
    ORDER BY CASE u.role WHEN 'coordinator' THEN 1 WHEN 'leader' THEN 2 ELSE 3 END, u.display_name COLLATE NOCASE
  `).all().map(formatMember);

  const listCoordinatorLeaders = (coordinatorId) => db.prepare(`
    SELECT u.*, m.name AS municipality_name, c.display_name AS coordinator_name
    FROM users u
    LEFT JOIN municipalities m ON m.id = u.municipality_id
    LEFT JOIN users c ON c.id = u.coordinator_id
    WHERE u.role = 'leader' AND u.coordinator_id = ?
    ORDER BY u.display_name COLLATE NOCASE
  `).all(coordinatorId).map(formatMember);

  async function handleApi(req, res, url) {
    const route = `${req.method} ${url.pathname}`;

    if (route === 'POST /api/login') {
      const body = await readJson(req);
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);
      if (!user || user.blocked || !verifyPassword(password, user.password_hash)) return fail(res, 401, 'Usuario o contraseña incorrectos.');
      const token = randomBytes(32).toString('base64url');
      const csrf = randomBytes(24).toString('base64url');
      const expiresAt = Date.now() + sessionHours * 60 * 60 * 1000;
      db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)').run(tokenDigest(token), user.id, csrf, expiresAt);
      const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
      const headers = { 'Set-Cookie': `${cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionHours * 60 * 60}${secure}` };
      return sendJson(res, 200, { user: safeUser(user), csrf }, headers);
    }

    if (route === 'GET /api/state') {
      const session = getSession(req);
      const campaign = campaignState();
      if (!session) {
        return sendJson(res, 200, { user: null, csrf: null, campaign });
      }
      const role = session.user.role;
      const payload = {
        user: safeUser(session.user),
        csrf: session.csrf,
        campaign,
        needsCampaign: Boolean(role === 'candidate' && !campaign),
      };
      if (role === 'global_admin') {
        payload.candidate = accountState('candidate');
        const accounts = db.prepare(`
          SELECT id, display_name AS displayName, username, role, blocked, must_change_password AS mustChangePassword, created_at AS createdAt
          FROM users
          ORDER BY CASE role
            WHEN 'global_admin' THEN 1
            WHEN 'candidate' THEN 2
            WHEN 'chief' THEN 3
            WHEN 'coordinator' THEN 4
            WHEN 'leader' THEN 5
            ELSE 6
          END, display_name COLLATE NOCASE
        `).all().map((u) => ({
          ...u,
          blocked: Boolean(u.blocked),
          mustChangePassword: Boolean(u.mustChangePassword),
        }));
        const muniCount = db.prepare('SELECT COUNT(*) AS count FROM municipalities').get().count;
        const locCount = db.prepare('SELECT COUNT(*) AS count FROM localities').get().count;
        payload.systemOverview = {
          accounts,
          counts: {
            totalUsers: accounts.length,
            activeUsers: accounts.filter((a) => !a.blocked).length,
            blockedUsers: accounts.filter((a) => a.blocked).length,
            municipalities: muniCount,
            localities: locCount,
          },
        };
      } else if (role === 'candidate' || role === 'chief') {
        if (role === 'candidate') payload.chief = accountState('chief');
        payload.territories = {
          municipalities: listMunicipalities(),
          localities: listLocalities(),
        };
        payload.team = listTeam();
      } else if (role === 'coordinator') {
        const muni = session.user.municipality_id
          ? db.prepare('SELECT id, name FROM municipalities WHERE id = ?').get(session.user.municipality_id) || null
          : null;
        payload.assignedMunicipality = muni;
        payload.localities = muni ? listLocalities(muni.id) : [];
        payload.leaders = listCoordinatorLeaders(session.user.id);
      } else if (role === 'leader') {
        const supervisor = session.user.coordinator_id
          ? db.prepare(`
              SELECT u.id, u.display_name AS displayName, u.username, m.id AS municipalityId, m.name AS municipalityName
              FROM users u
              LEFT JOIN municipalities m ON m.id = u.municipality_id
              WHERE u.id = ?
            `).get(session.user.coordinator_id) || null
          : null;
        payload.supervisor = supervisor;
        payload.assignedLocalities = getLeaderLocalities(session.user.id);
      }
      return sendJson(res, 200, payload);
    }

    if (route === 'POST /api/logout') {
      const session = requireSession(req, res, null, true);
      if (!session) return;
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenDigest(session.token));
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
    }

    if (route === 'POST /api/change-password') {
      const session = getSession(req);
      if (!session) return fail(res, 401, 'Inicia sesión para continuar.');
      const body = await readJson(req);
      if (body.csrf !== session.csrf && req.headers['x-csrf-token'] !== session.csrf) return fail(res, 403, 'Actualiza la página e inténtalo de nuevo.');
      if (!validatePassword(body.password)) return fail(res, 400, 'Usa una contraseña de al menos 12 caracteres.');
      if (body.password !== body.confirmPassword) return fail(res, 400, 'Las contraseñas no coinciden.');
      const currentHash = tokenDigest(session.token);
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(makePasswordHash(body.password), session.user.id);
      const csrf = randomBytes(24).toString('base64url');
      db.prepare('UPDATE sessions SET csrf_token = ? WHERE token_hash = ?').run(csrf, currentHash);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(session.user.id, currentHash);
      return sendJson(res, 200, { ok: true, csrf });
    }

    if (route === 'POST /api/admin/candidate') {
      const session = requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (accountState('candidate')) return fail(res, 409, 'Ya existe la única cuenta de candidato.');
      const body = await readJson(req);
      const displayName = validateName(body.displayName);
      const username = validateUsername(body.username);
      const password = body.temporaryPassword;
      if (!displayName) return fail(res, 400, 'Escribe el nombre del candidato.');
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');
      if (!validatePassword(password)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      try {
        db.prepare('INSERT INTO users (display_name, username, role, password_hash, must_change_password) VALUES (?, ?, ?, ?, 1)').run(displayName, username, 'candidate', makePasswordHash(password));
        return sendJson(res, 201, { ok: true, candidate: accountState('candidate') });
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) return fail(res, 409, 'Ese usuario ya está en uso.');
        throw error;
      }
    }

    if (route === 'POST /api/admin/candidate/block') {
      const session = requireSession(req, res, ['global_admin']);
      if (!session) return;
      const candidate = accountState('candidate');
      if (!candidate) return fail(res, 404, 'Todavía no hay una cuenta de candidato.');
      const body = await readJson(req);
      db.prepare('UPDATE users SET blocked = ? WHERE role = ?').run(body.blocked ? 1 : 0, 'candidate');
      if (body.blocked) db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE role = ?)').run('candidate');
      return sendJson(res, 200, { ok: true, candidate: accountState('candidate') });
    }

    if (route === 'POST /api/admin/candidate/reset-password') {
      const session = requireSession(req, res, ['global_admin']);
      if (!session) return;
      const body = await readJson(req);
      if (!accountState('candidate')) return fail(res, 404, 'Todavía no hay una cuenta de candidato.');
      if (!validatePassword(body.temporaryPassword)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE role = ?').run(makePasswordHash(body.temporaryPassword), 'candidate');
      db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE role = ?)').run('candidate');
      return sendJson(res, 200, { ok: true, candidate: accountState('candidate') });
    }

    if (route === 'POST /api/campaign') {
      const session = requireSession(req, res, ['candidate']);
      if (!session) return;
      if (campaignState()) return fail(res, 409, 'La campaña única ya está configurada.');
      const body = await readJson(req);
      const name = validateName(body.name);
      const scopeType = body.scopeType;
      const department = validateName(body.department);
      const municipality = scopeType === 'municipality' ? validateName(body.municipality) : null;
      if (!name || !department || !['department', 'municipality'].includes(scopeType) || (scopeType === 'municipality' && !municipality)) {
        return fail(res, 400, 'Completa el nombre de campaña y el territorio requerido.');
      }
      db.prepare('INSERT INTO campaigns (id, name, scope_type, department, municipality) VALUES (1, ?, ?, ?, ?)').run(name, scopeType, department, municipality);
      if (scopeType === 'municipality' && municipality) {
        db.prepare('INSERT OR IGNORE INTO municipalities (name) VALUES (?)').run(municipality);
      }
      return sendJson(res, 201, { ok: true, campaign: campaignState() });
    }

    if (route === 'POST /api/candidate/chief') {
      const session = requireSession(req, res, ['candidate']);
      if (!session) return;
      if (!campaignState()) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      if (accountState('chief')) return fail(res, 409, 'Ya existe la única cuenta del jefe de campaña.');
      const body = await readJson(req);
      const displayName = validateName(body.displayName);
      const username = validateUsername(body.username);
      const password = body.temporaryPassword;
      if (!displayName) return fail(res, 400, 'Escribe el nombre del jefe de campaña.');
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');
      if (!validatePassword(password)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      try {
        db.prepare('INSERT INTO users (display_name, username, role, password_hash, must_change_password) VALUES (?, ?, ?, ?, 1)').run(displayName, username, 'chief', makePasswordHash(password));
        return sendJson(res, 201, { ok: true, chief: accountState('chief') });
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) return fail(res, 409, 'Ese usuario ya está en uso.');
        throw error;
      }
    }

    // ---- Sprint 2: Team accounts (#5) ----
    if (route === 'POST /api/team') {
      const session = requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!campaignState()) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const body = await readJson(req);
      const displayName = validateName(body.displayName);
      const username = validateUsername(body.username);
      const role = String(body.role || '');
      const password = body.temporaryPassword;
      if (!TEAM_ROLES.has(role)) return fail(res, 400, 'Selecciona un rol válido (coordinador, líder o testigo).');
      if (!displayName) return fail(res, 400, 'Escribe el nombre completo.');
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');
      if (!validatePassword(password)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');

      let municipalityId = null;
      if (role === 'coordinator' && body.municipalityId != null && body.municipalityId !== '') {
        municipalityId = toPositiveInt(body.municipalityId);
        if (!municipalityId || !db.prepare('SELECT id FROM municipalities WHERE id = ?').get(municipalityId)) {
          return fail(res, 400, 'El municipio seleccionado no existe.');
        }
      }
      let coordinatorId = null;
      if (role === 'leader' && body.coordinatorId != null && body.coordinatorId !== '') {
        coordinatorId = toPositiveInt(body.coordinatorId);
        const coord = coordinatorId && db.prepare('SELECT id, role FROM users WHERE id = ?').get(coordinatorId);
        if (!coord || coord.role !== 'coordinator') return fail(res, 400, 'El coordinador seleccionado no existe.');
      }

      try {
        const result = db.prepare(`
          INSERT INTO users (display_name, username, role, password_hash, must_change_password, municipality_id, coordinator_id)
          VALUES (?, ?, ?, ?, 1, ?, ?)
        `).run(displayName, username, role, makePasswordHash(password), municipalityId, coordinatorId);
        return sendJson(res, 201, { ok: true, member: getMemberById(Number(result.lastInsertRowid)) });
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) return fail(res, 409, 'Ese usuario ya está en uso.');
        throw error;
      }
    }

    const teamMemberMatch = url.pathname.match(/^\/api\/team\/(\d+)$/);
    if (req.method === 'PATCH' && teamMemberMatch) {
      const session = requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      const targetId = toPositiveInt(teamMemberMatch[1]);
      const target = targetId && db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
      if (!target || !TEAM_ROLES.has(target.role)) return fail(res, 404, 'No encontramos esa cuenta del equipo.');
      const body = await readJson(req);
      const displayName = body.displayName !== undefined ? validateName(body.displayName) : target.display_name;
      const username = body.username !== undefined ? validateUsername(body.username) : target.username;
      if (!displayName) return fail(res, 400, 'Escribe un nombre válido.');
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');

      let coordinatorId = target.coordinator_id;
      if (target.role === 'leader' && body.coordinatorId !== undefined) {
        if (body.coordinatorId === null || body.coordinatorId === '') {
          coordinatorId = null;
        } else {
          coordinatorId = toPositiveInt(body.coordinatorId);
          const coord = coordinatorId && db.prepare('SELECT id, role FROM users WHERE id = ?').get(coordinatorId);
          if (!coord || coord.role !== 'coordinator') return fail(res, 400, 'El coordinador seleccionado no existe.');
        }
      }

      try {
        db.prepare('UPDATE users SET display_name = ?, username = ?, coordinator_id = ? WHERE id = ?')
          .run(displayName, username, coordinatorId, targetId);
        return sendJson(res, 200, { ok: true, member: getMemberById(targetId) });
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) return fail(res, 409, 'Ese usuario ya está en uso.');
        throw error;
      }
    }

    const teamBlockMatch = url.pathname.match(/^\/api\/team\/(\d+)\/block$/);
    if (req.method === 'POST' && teamBlockMatch) {
      const session = requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      const targetId = toPositiveInt(teamBlockMatch[1]);
      const target = targetId && db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
      if (!target || !TEAM_ROLES.has(target.role)) return fail(res, 404, 'No encontramos esa cuenta del equipo.');
      const body = await readJson(req);
      const blocked = body.blocked ? 1 : 0;
      db.prepare('UPDATE users SET blocked = ? WHERE id = ?').run(blocked, targetId);
      if (blocked) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
      return sendJson(res, 200, { ok: true, member: getMemberById(targetId) });
    }

    const teamResetMatch = url.pathname.match(/^\/api\/team\/(\d+)\/reset-password$/);
    if (req.method === 'POST' && teamResetMatch) {
      const session = requireSession(req, res, ['chief']);
      if (!session) return;
      const targetId = toPositiveInt(teamResetMatch[1]);
      const target = targetId && db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
      if (!target || !TEAM_ROLES.has(target.role)) return fail(res, 404, 'No encontramos esa cuenta del equipo.');
      const body = await readJson(req);
      if (!validatePassword(body.temporaryPassword)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(makePasswordHash(body.temporaryPassword), targetId);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
      return sendJson(res, 200, { ok: true, member: getMemberById(targetId) });
    }

    // ---- Sprint 2: Territories (#6) ----
    if (route === 'POST /api/territories/municipalities') {
      const session = requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      const campaign = campaignState();
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      if (campaign.scope_type === 'municipality') {
        return fail(res, 400, 'La campaña es de alcance municipal y solo cubre el municipio configurado.');
      }
      const body = await readJson(req);
      const name = validateName(body.name);
      if (!name) return fail(res, 400, 'Escribe el nombre del municipio.');
      try {
        const result = db.prepare('INSERT INTO municipalities (name) VALUES (?)').run(name);
        return sendJson(res, 201, { ok: true, municipality: { id: Number(result.lastInsertRowid), name } });
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) return fail(res, 409, 'Ese municipio ya está registrado.');
        throw error;
      }
    }

    if (route === 'POST /api/territories/localities') {
      const session = requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!campaignState()) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const body = await readJson(req);
      const municipalityId = toPositiveInt(body.municipalityId);
      const name = validateName(body.name);
      const kind = String(body.kind || 'barrio');
      if (!municipalityId) return fail(res, 400, 'Selecciona un municipio.');
      const muni = db.prepare('SELECT id, name FROM municipalities WHERE id = ?').get(municipalityId);
      if (!muni) return fail(res, 404, 'El municipio seleccionado no existe.');
      if (!name) return fail(res, 400, 'Escribe el nombre del barrio o vereda.');
      if (!LOCALITY_KINDS.has(kind)) return fail(res, 400, 'El tipo debe ser barrio o vereda.');
      try {
        const result = db.prepare('INSERT INTO localities (municipality_id, name, kind) VALUES (?, ?, ?)').run(municipalityId, name, kind);
        return sendJson(res, 201, {
          ok: true,
          locality: { id: Number(result.lastInsertRowid), municipalityId, municipalityName: muni.name, name, kind },
        });
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) return fail(res, 409, 'Ese barrio o vereda ya existe en este municipio.');
        throw error;
      }
    }

    // ---- Sprint 2: Coordinator municipality assignment (#7) ----
    const coordMuniMatch = url.pathname.match(/^\/api\/coordinators\/(\d+)\/municipality$/);
    if (req.method === 'PUT' && coordMuniMatch) {
      const session = requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      const coordId = toPositiveInt(coordMuniMatch[1]);
      const coord = coordId && db.prepare('SELECT id, role FROM users WHERE id = ?').get(coordId);
      if (!coord || coord.role !== 'coordinator') return fail(res, 404, 'No encontramos ese coordinador.');
      const body = await readJson(req);
      let municipalityId = null;
      if (body.municipalityId !== null && body.municipalityId !== '') {
        municipalityId = toPositiveInt(body.municipalityId);
        if (!municipalityId || !db.prepare('SELECT id FROM municipalities WHERE id = ?').get(municipalityId)) {
          return fail(res, 400, 'El municipio seleccionado no existe.');
        }
      }
      db.prepare('UPDATE users SET municipality_id = ? WHERE id = ?').run(municipalityId, coordId);
      return sendJson(res, 200, { ok: true, member: getMemberById(coordId) });
    }

    // ---- Sprint 2: Leader localities assignment (#8) ----
    const leaderLocMatch = url.pathname.match(/^\/api\/leaders\/(\d+)\/localities$/);
    if (req.method === 'PUT' && leaderLocMatch) {
      const session = requireSession(req, res, ['coordinator', 'candidate']);
      if (!session) return;
      const leaderId = toPositiveInt(leaderLocMatch[1]);
      const leader = leaderId && db.prepare('SELECT id, role, coordinator_id FROM users WHERE id = ?').get(leaderId);
      if (!leader || leader.role !== 'leader') return fail(res, 404, 'No encontramos ese líder.');
      if (session.user.role === 'coordinator' && leader.coordinator_id !== session.user.id) {
        return fail(res, 403, 'Solo puedes asignar territorios a líderes bajo tu supervisión.');
      }
      if (!leader.coordinator_id) {
        return fail(res, 400, 'Asigna primero un coordinador a este líder.');
      }
      const supervisor = db.prepare('SELECT id, municipality_id FROM users WHERE id = ?').get(leader.coordinator_id);
      if (!supervisor?.municipality_id) {
        return fail(res, 400, 'El coordinador asignado aún no tiene un municipio configurado.');
      }
      const body = await readJson(req);
      if (!Array.isArray(body.localityIds)) return fail(res, 400, 'Envía la lista de barrios o veredas.');
      const uniqueIds = [...new Set(body.localityIds.map(toPositiveInt))];
      if (uniqueIds.some((id) => id === null)) return fail(res, 400, 'Uno de los territorios seleccionados no es válido.');

      for (const localityId of uniqueIds) {
        const loc = db.prepare('SELECT id, municipality_id FROM localities WHERE id = ?').get(localityId);
        if (!loc) return fail(res, 400, 'Uno de los barrios o veredas no existe.');
        if (loc.municipality_id !== supervisor.municipality_id) {
          return fail(res, 400, 'Solo puedes asignar barrios o veredas dentro del municipio de su coordinador.');
        }
      }

      db.exec('BEGIN;');
      try {
        db.prepare('DELETE FROM leader_localities WHERE leader_id = ?').run(leaderId);
        const insertLoc = db.prepare('INSERT INTO leader_localities (leader_id, locality_id) VALUES (?, ?)');
        for (const localityId of uniqueIds) insertLoc.run(leaderId, localityId);
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
      return sendJson(res, 200, { ok: true, localities: getLeaderLocalities(leaderId), member: getMemberById(leaderId) });
    }

    return fail(res, 404, 'No encontramos esa acción.');
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.headers.origin) {
          const originHost = new URL(req.headers.origin).host;
          if (originHost !== req.headers.host) return fail(res, 403, 'Origen de solicitud no permitido.');
        }
        return await handleApi(req, res, url);
      }
      const requested = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, '');
      const path = requested ? join(publicDir, requested) : join(publicDir, 'index.html');
      if (!path.startsWith(publicDir)) return fail(res, 403, 'Ruta no permitida.');
      let body;
      try { body = await readFile(path); }
      catch { body = await readFile(join(publicDir, 'index.html')); }
      res.writeHead(200, {
        'Content-Type': mime[extname(path)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin',
      });
      res.end(body);
    } catch (error) {
      if (!res.headersSent) sendJson(res, error.status || 500, { error: error.status ? error.message : 'Ocurrió un error interno.' });
      if (!error.status) console.error(error);
    }
  });

  return {
    server,
    db,
    close: () => new Promise((resolve) => server.close(() => { db.close(); resolve(); })),
  };
}
