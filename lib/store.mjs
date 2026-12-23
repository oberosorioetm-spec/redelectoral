import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROLE_ORDER = {
  global_admin: 1,
  candidate: 2,
  chief: 3,
  coordinator: 4,
  leader: 5,
  witness: 6,
};

const dupError = () => Object.assign(new Error('DUPLICATE'), { code: 'DUPLICATE' });

function initSqliteDatabase(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      candidate_name TEXT,
      candidate_document TEXT,
      candidate_phone TEXT,
      scope_type TEXT NOT NULL CHECK (scope_type IN ('department', 'municipality')),
      department TEXT NOT NULL,
      municipality TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      suspended_by_name TEXT,
      suspended_by_role TEXT,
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

  const existingCampaignsTable = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'campaigns'`).get();
  if (existingCampaignsTable && (!existingCampaignsTable.sql.includes('status') || !existingCampaignsTable.sql.includes('candidate_name') || existingCampaignsTable.sql.includes('CHECK (id = 1)'))) {
    const hasCandidateCols = existingCampaignsTable.sql.includes('candidate_name');
    const hasStatusCol = existingCampaignsTable.sql.includes('status');
    db.exec(`
      BEGIN;
      CREATE TABLE campaigns_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        candidate_name TEXT,
        candidate_document TEXT,
        candidate_phone TEXT,
        scope_type TEXT NOT NULL CHECK (scope_type IN ('department', 'municipality')),
        department TEXT NOT NULL,
        municipality TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO campaigns_new (id, name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status, created_at)
      SELECT id, name,
        ${hasCandidateCols ? 'candidate_name, candidate_document, candidate_phone,' : 'NULL, NULL, NULL,'}
        scope_type, department, municipality,
        ${hasStatusCol ? 'status,' : "'active',"}
        created_at
      FROM campaigns;
      DROP TABLE campaigns;
      ALTER TABLE campaigns_new RENAME TO campaigns;
      COMMIT;
    `);
  }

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
        campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
        document_number TEXT,
        phone TEXT,
        goal_target INTEGER NOT NULL DEFAULT 0,
        blocked_by_name TEXT,
        blocked_by_role TEXT,
        blocked_by_username TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_candidate_per_campaign ON users(campaign_id, role) WHERE role = 'candidate' AND campaign_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS one_chief_per_campaign ON users(campaign_id, role) WHERE role = 'chief' AND campaign_id IS NOT NULL;
    `);
  } else if (!existingUsers.sql.includes("'coordinator'") || !existingUsers.sql.includes('campaign_id') || !existingUsers.sql.includes('document_number')) {
    const hasCoordinator = existingUsers.sql.includes("'coordinator'");
    const hasCampaignId = existingUsers.sql.includes('campaign_id');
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
          campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
          document_number TEXT,
          phone TEXT,
          goal_target INTEGER NOT NULL DEFAULT 0,
          blocked_by_name TEXT,
          blocked_by_role TEXT,
          blocked_by_username TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO users_new (id, display_name, username, role, password_hash, blocked, must_change_password, ${hasCoordinator ? 'municipality_id, coordinator_id,' : ''} ${hasCampaignId ? 'campaign_id,' : ''} created_at)
        SELECT id, display_name, username, role, password_hash, blocked, must_change_password, ${hasCoordinator ? 'municipality_id, coordinator_id,' : ''} ${hasCampaignId ? 'campaign_id,' : ''} created_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
        CREATE UNIQUE INDEX IF NOT EXISTS one_candidate_per_campaign ON users(campaign_id, role) WHERE role = 'candidate' AND campaign_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS one_chief_per_campaign ON users(campaign_id, role) WHERE role = 'chief' AND campaign_id IS NOT NULL;
      `);
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  } else {
    db.exec(`
      DROP INDEX IF EXISTS one_candidate;
      DROP INDEX IF EXISTS one_chief;
      CREATE UNIQUE INDEX IF NOT EXISTS one_candidate_per_campaign ON users(campaign_id, role) WHERE role = 'candidate' AND campaign_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS one_chief_per_campaign ON users(campaign_id, role) WHERE role = 'chief' AND campaign_id IS NOT NULL;
    `);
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
    CREATE TABLE IF NOT EXISTS coordinator_municipalities (
      coordinator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      municipality_id INTEGER NOT NULL REFERENCES municipalities(id) ON DELETE CASCADE,
      PRIMARY KEY (coordinator_id, municipality_id)
    );
    INSERT OR IGNORE INTO coordinator_municipalities (coordinator_id, municipality_id)
    SELECT id, municipality_id FROM users WHERE role = 'coordinator' AND municipality_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS api_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      base_url TEXT NOT NULL,
      http_method TEXT NOT NULL DEFAULT 'GET' CHECK (http_method IN ('GET', 'POST')),
      doc_param TEXT NOT NULL DEFAULT 'documento',
      auth_type TEXT NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none', 'bearer', 'header')),
      auth_header TEXT,
      auth_token TEXT,
      timeout_ms INTEGER NOT NULL DEFAULT 6000,
      last_test_status TEXT,
      last_test_at TEXT,
      last_test_http_code INTEGER,
      last_test_message TEXT,
      last_test_response TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS api_usage_logs (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      success INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS supporters (
      id INTEGER PRIMARY KEY,
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      document_number TEXT NOT NULL,
      full_name TEXT NOT NULL,
      phone TEXT,
      municipality_id INTEGER REFERENCES municipalities(id) ON DELETE SET NULL,
      locality_id INTEGER REFERENCES localities(id) ON DELETE SET NULL,
      polling_place TEXT,
      polling_table TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'invalid', 'retired')),
      accepted_support INTEGER NOT NULL DEFAULT 1,
      accepted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      accepted_by_name TEXT NOT NULL,
      accepted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      registered_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      registered_by_name TEXT NOT NULL,
      assigned_leader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      api_lookup_status TEXT NOT NULL DEFAULT 'none',
      api_result_confirmed INTEGER NOT NULL DEFAULT 0,
      retired_by_name TEXT,
      retired_at TEXT,
      voted INTEGER NOT NULL DEFAULT 0,
      voted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      voted_by_name TEXT,
      voted_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (campaign_id, document_number COLLATE NOCASE)
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY,
      campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
      actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      summary TEXT NOT NULL,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS polling_stations (
      id INTEGER PRIMARY KEY,
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      municipality_id INTEGER NOT NULL REFERENCES municipalities(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      tables_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (campaign_id, municipality_id, name COLLATE NOCASE)
    );
    CREATE TABLE IF NOT EXISTS witness_assignments (
      id INTEGER PRIMARY KEY,
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      witness_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      station_id INTEGER REFERENCES polling_stations(id) ON DELETE SET NULL,
      municipality_id INTEGER REFERENCES municipalities(id) ON DELETE SET NULL,
      polling_place TEXT NOT NULL,
      polling_table TEXT NOT NULL,
      attendance_status TEXT NOT NULL DEFAULT 'pending' CHECK (attendance_status IN ('pending', 'attended', 'absent')),
      attendance_updated_by_name TEXT,
      attendance_updated_at TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (campaign_id, witness_user_id)
    );
  `);

  const ensureColumn = (table, column, definition) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };
  ensureColumn('users', 'blocked_by_name', 'TEXT');
  ensureColumn('users', 'blocked_by_role', 'TEXT');
  ensureColumn('users', 'blocked_by_username', 'TEXT');
  ensureColumn('campaigns', 'suspended_by_name', 'TEXT');
  ensureColumn('campaigns', 'suspended_by_role', 'TEXT');
  ensureColumn('supporters', 'voted', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('supporters', 'voted_by_user_id', 'INTEGER');
  ensureColumn('supporters', 'voted_by_name', 'TEXT');
  ensureColumn('supporters', 'voted_at', 'TEXT');

  const existingCampaign = db.prepare('SELECT scope_type, municipality FROM campaigns ORDER BY id ASC LIMIT 1').get();
  if (existingCampaign?.scope_type === 'municipality' && existingCampaign.municipality) {
    db.prepare('INSERT OR IGNORE INTO municipalities (name) VALUES (?)').run(existingCampaign.municipality);
  }
}

export function createSqliteStore(dbPath) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  initSqliteDatabase(db);

  const getLeaderLocalities = (leaderId) => db.prepare(`
    SELECT l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind
    FROM leader_localities ll
    JOIN localities l ON l.id = ll.locality_id
    JOIN municipalities m ON m.id = l.municipality_id
    WHERE ll.leader_id = ?
    ORDER BY l.name COLLATE NOCASE
  `).all(leaderId);

  const getCoordinatorMunicipalities = (coordId) => {
    const rows = db.prepare(`
      SELECT m.id, m.name
      FROM coordinator_municipalities cm
      JOIN municipalities m ON m.id = cm.municipality_id
      WHERE cm.coordinator_id = ?
      ORDER BY m.name COLLATE NOCASE
    `).all(Number(coordId));
    if (rows.length > 0) return rows.map((m) => ({ id: Number(m.id), name: m.name }));
    const fallback = db.prepare(`
      SELECT m.id, m.name
      FROM users u
      JOIN municipalities m ON m.id = u.municipality_id
      WHERE u.id = ?
    `).get(Number(coordId));
    return fallback ? [{ id: Number(fallback.id), name: fallback.name }] : [];
  };

  const formatMember = (row) => {
    const assignedMunicipalities = row.role === 'coordinator' ? getCoordinatorMunicipalities(row.id) : [];
    const municipalityIds = assignedMunicipalities.map((m) => m.id);
    const primaryMuniId = municipalityIds[0] || (row.municipality_id ? Number(row.municipality_id) : null);
    const primaryMuniName = assignedMunicipalities.length > 0
      ? assignedMunicipalities.map((m) => m.name).join(', ')
      : (row.municipality_name || null);
    return {
      id: row.id,
      displayName: row.display_name,
      username: row.username,
      role: row.role,
      blocked: Boolean(row.blocked),
      mustChangePassword: Boolean(row.must_change_password),
      campaignId: row.campaign_id ? Number(row.campaign_id) : null,
      documentNumber: row.document_number || null,
      phone: row.phone || null,
      goalTarget: Number(row.goal_target || 0),
      municipalityId: primaryMuniId,
      municipalityName: primaryMuniName,
      municipalityIds,
      assignedMunicipalities,
      coordinatorId: row.coordinator_id || null,
      coordinatorName: row.coordinator_name || null,
      localities: row.role === 'leader' ? getLeaderLocalities(row.id) : [],
    };
  };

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

  const getAccountState = (role, campaignId = null) => {
    const user = campaignId
      ? db.prepare('SELECT id, display_name, username, blocked, must_change_password, campaign_id, document_number, phone, goal_target FROM users WHERE role = ? AND campaign_id = ?').get(role, Number(campaignId))
      : db.prepare('SELECT id, display_name, username, blocked, must_change_password, campaign_id, document_number, phone, goal_target FROM users WHERE role = ?').get(role);
    return user
      ? {
          ...user,
          campaignId: user.campaign_id ? Number(user.campaign_id) : null,
          documentNumber: user.document_number || null,
          phone: user.phone || null,
          goalTarget: Number(user.goal_target || 0),
          blocked: Boolean(user.blocked),
          mustChangePassword: Boolean(user.must_change_password),
        }
      : null;
  };

  return {
    kind: 'sqlite',
    db,

    async ensureBootstrapAdmin({ username, passwordHash }) {
      const existing = db.prepare('SELECT id FROM users WHERE role = ?').get('global_admin');
      if (existing) return false;
      db.prepare('INSERT INTO users (display_name, username, role, password_hash) VALUES (?, ?, ?, ?)')
        .run('Admin global', username, 'global_admin', passwordHash);
      return true;
    },

    async findUserByUsername(username) {
      return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) || null;
    },

    async findUserById(id) {
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
    },

    async getAccountState(role, campaignId = null) {
      return getAccountState(role, campaignId);
    },

    async createSession({ tokenHash, userId, csrfToken, expiresAt }) {
      db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)')
        .run(tokenHash, userId, csrfToken, expiresAt);
    },

    async getSessionRow(tokenHash) {
      return db.prepare(`SELECT s.csrf_token, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(tokenHash) || null;
    },

    async deleteSession(tokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    },

    async deleteUserSessions(userId, exceptTokenHash = null) {
      if (exceptTokenHash) {
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, exceptTokenHash);
      } else {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      }
    },

    async deleteSessionsByRole(role) {
      db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE role = ?)').run(role);
    },

    async deleteNonAdminSessions() {
      db.prepare(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role != 'global_admin')`).run();
    },

    async updateUserPassword(userId, passwordHash, mustChangePassword) {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?')
        .run(passwordHash, mustChangePassword ? 1 : 0, userId);
    },

    async updateSessionCsrf(tokenHash, csrfToken) {
      db.prepare('UPDATE sessions SET csrf_token = ? WHERE token_hash = ?').run(csrfToken, tokenHash);
    },

    async getCampaign() {
      return db.prepare('SELECT id, name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status, suspended_by_name, suspended_by_role, created_at FROM campaigns ORDER BY id ASC LIMIT 1').get() || null;
    },

    async listCampaigns() {
      return db.prepare('SELECT id, name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status, suspended_by_name, suspended_by_role, created_at FROM campaigns ORDER BY id ASC').all();
    },

    async findCampaignById(id) {
      return db.prepare('SELECT id, name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status, suspended_by_name, suspended_by_role, created_at FROM campaigns WHERE id = ?').get(Number(id)) || null;
    },

    async createCampaign({ name, candidateName = null, candidateDocument = null, candidatePhone = null, scopeType, department, municipality }) {
      const result = db.prepare(`INSERT INTO campaigns (name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`)
        .run(name, candidateName, candidateDocument, candidatePhone, scopeType, department, municipality);
      if (scopeType === 'municipality' && municipality) {
        db.prepare('INSERT OR IGNORE INTO municipalities (name) VALUES (?)').run(municipality);
      }
      return db.prepare('SELECT id, name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status, suspended_by_name, suspended_by_role, created_at FROM campaigns WHERE id = ?').get(Number(result.lastInsertRowid));
    },

    async updateCampaign(id, { name, candidateName = null, candidateDocument = null, candidatePhone = null, scopeType, department, municipality }) {
      const result = db.prepare('UPDATE campaigns SET name = ?, candidate_name = ?, candidate_document = ?, candidate_phone = ?, scope_type = ?, department = ?, municipality = ? WHERE id = ?')
        .run(name, candidateName, candidateDocument, candidatePhone, scopeType, department, municipality, Number(id));
      if (!result.changes) return null;
      if (scopeType === 'municipality' && municipality) {
        db.prepare('INSERT OR IGNORE INTO municipalities (name) VALUES (?)').run(municipality);
      }
      return db.prepare('SELECT id, name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status, suspended_by_name, suspended_by_role, created_at FROM campaigns WHERE id = ?').get(Number(id));
    },

    async setCampaignSuspended(id, suspended, actor = null) {
      const status = suspended ? 'suspended' : 'active';
      const byName = suspended ? (actor?.name || 'Admin global') : null;
      const byRole = suspended ? (actor?.role || 'global_admin') : null;
      const result = db.prepare('UPDATE campaigns SET status = ?, suspended_by_name = ?, suspended_by_role = ? WHERE id = ?')
        .run(status, byName, byRole, Number(id));
      if (!result.changes) return null;
      if (suspended) {
        db.prepare(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE campaign_id = ? AND role != 'global_admin')`).run(Number(id));
      }
      return db.prepare('SELECT id, name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status, suspended_by_name, suspended_by_role, created_at FROM campaigns WHERE id = ?').get(Number(id));
    },

    async deleteCampaign(id) {
      db.prepare('DELETE FROM users WHERE campaign_id = ?').run(Number(id));
      const result = db.prepare('DELETE FROM campaigns WHERE id = ?').run(Number(id));
      return result.changes > 0;
    },

    async createUser({ displayName, username, role, passwordHash, mustChangePassword = true, municipalityId = null, municipalityIds = null, coordinatorId = null, campaignId = null, documentNumber = null, phone = null, goalTarget = 0 }) {
      const muniIds = Array.isArray(municipalityIds)
        ? [...new Set(municipalityIds.map(Number).filter(Boolean))]
        : (municipalityId ? [Number(municipalityId)] : []);
      const primaryMuniId = muniIds[0] || null;
      try {
        const result = db.prepare(`
          INSERT INTO users (display_name, username, role, password_hash, must_change_password, municipality_id, coordinator_id, campaign_id, document_number, phone, goal_target)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(displayName, username, role, passwordHash, mustChangePassword ? 1 : 0, primaryMuniId, coordinatorId, campaignId, documentNumber, phone, Number(goalTarget || 0));
        const newId = Number(result.lastInsertRowid);
        if (role === 'coordinator' && muniIds.length) {
          const insertMuni = db.prepare('INSERT OR IGNORE INTO coordinator_municipalities (coordinator_id, municipality_id) VALUES (?, ?)');
          for (const mid of muniIds) insertMuni.run(newId, mid);
        }
        return getMemberById(newId);
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) throw dupError();
        throw error;
      }
    },

    async attachUserToCampaign(userId, campaignId) {
      db.prepare('UPDATE users SET campaign_id = ? WHERE id = ?').run(Number(campaignId), Number(userId));
    },

    async setRoleBlocked(role, blocked, actor = null) {
      const isBlocked = Boolean(blocked);
      const byName = isBlocked ? (actor?.name || null) : null;
      const byRole = isBlocked ? (actor?.role || null) : null;
      const byUsername = isBlocked ? (actor?.username || null) : null;
      db.prepare('UPDATE users SET blocked = ?, blocked_by_name = ?, blocked_by_role = ?, blocked_by_username = ? WHERE role = ?')
        .run(isBlocked ? 1 : 0, byName, byRole, byUsername, role);
      if (isBlocked) db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE role = ?)').run(role);
      return getAccountState(role);
    },

    async resetRolePassword(role, passwordHash) {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE role = ?').run(passwordHash, role);
      db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE role = ?)').run(role);
      return getAccountState(role);
    },

    async listSystemAccounts() {
      return db.prepare(`
        SELECT id, display_name AS displayName, username, role, blocked, must_change_password AS mustChangePassword, campaign_id AS campaignId, coordinator_id AS coordinatorId, created_at AS createdAt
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
        campaignId: u.campaignId ? Number(u.campaignId) : null,
        coordinatorId: u.coordinatorId ? Number(u.coordinatorId) : null,
        blocked: Boolean(u.blocked),
        mustChangePassword: Boolean(u.mustChangePassword),
      }));
    },

    async getTerritoryCounts() {
      const municipalities = db.prepare('SELECT COUNT(*) AS count FROM municipalities').get().count;
      const localities = db.prepare('SELECT COUNT(*) AS count FROM localities').get().count;
      return { municipalities, localities };
    },

    async listMunicipalities() {
      return db.prepare('SELECT id, name FROM municipalities ORDER BY name COLLATE NOCASE').all();
    },

    async findMunicipalityById(id) {
      return db.prepare('SELECT id, name FROM municipalities WHERE id = ?').get(id) || null;
    },

    async createMunicipality(name) {
      try {
        const result = db.prepare('INSERT INTO municipalities (name) VALUES (?)').run(name);
        return { id: Number(result.lastInsertRowid), name };
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) throw dupError();
        throw error;
      }
    },

    async listLocalities(municipalityId = null) {
      return municipalityId
        ? db.prepare('SELECT l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind FROM localities l JOIN municipalities m ON m.id = l.municipality_id WHERE l.municipality_id = ? ORDER BY l.name COLLATE NOCASE').all(municipalityId)
        : db.prepare('SELECT l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind FROM localities l JOIN municipalities m ON m.id = l.municipality_id ORDER BY m.name COLLATE NOCASE, l.name COLLATE NOCASE').all();
    },

    async findLocalityById(id) {
      return db.prepare('SELECT id, municipality_id FROM localities WHERE id = ?').get(id) || null;
    },

    async createLocality({ municipalityId, name, kind }) {
      const muni = db.prepare('SELECT id, name FROM municipalities WHERE id = ?').get(municipalityId);
      if (!muni) return null;
      try {
        const result = db.prepare('INSERT INTO localities (municipality_id, name, kind) VALUES (?, ?, ?)').run(municipalityId, name, kind);
        return { id: Number(result.lastInsertRowid), municipalityId, municipalityName: muni.name, name, kind };
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) throw dupError();
        throw error;
      }
    },

    async getMemberById(id) {
      return getMemberById(id);
    },

    async listTeam() {
      return db.prepare(`
        SELECT u.*, m.name AS municipality_name, c.display_name AS coordinator_name
        FROM users u
        LEFT JOIN municipalities m ON m.id = u.municipality_id
        LEFT JOIN users c ON c.id = u.coordinator_id
        WHERE u.role IN ('coordinator', 'leader', 'witness')
        ORDER BY CASE u.role WHEN 'coordinator' THEN 1 WHEN 'leader' THEN 2 ELSE 3 END, u.display_name COLLATE NOCASE
      `).all().map(formatMember);
    },

    async listCoordinatorLeaders(coordinatorId) {
      return db.prepare(`
        SELECT u.*, m.name AS municipality_name, c.display_name AS coordinator_name
        FROM users u
        LEFT JOIN municipalities m ON m.id = u.municipality_id
        LEFT JOIN users c ON c.id = u.coordinator_id
        WHERE u.role = 'leader' AND u.coordinator_id = ?
        ORDER BY u.display_name COLLATE NOCASE
      `).all(coordinatorId).map(formatMember);
    },

    async updateTeamMember(id, { displayName, username, coordinatorId, documentNumber, phone, goalTarget }) {
      try {
        db.prepare('UPDATE users SET display_name = ?, username = ?, coordinator_id = ?, document_number = ?, phone = ?, goal_target = ? WHERE id = ?')
          .run(displayName, username, coordinatorId, documentNumber ?? null, phone ?? null, Number(goalTarget || 0), id);
        return getMemberById(id);
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) throw dupError();
        throw error;
      }
    },

    async setUserBlocked(id, blocked, actor = null) {
      const isBlocked = Boolean(blocked);
      const byName = isBlocked ? (actor?.name || null) : null;
      const byRole = isBlocked ? (actor?.role || null) : null;
      const byUsername = isBlocked ? (actor?.username || null) : null;
      db.prepare('UPDATE users SET blocked = ?, blocked_by_name = ?, blocked_by_role = ?, blocked_by_username = ? WHERE id = ?')
        .run(isBlocked ? 1 : 0, byName, byRole, byUsername, id);
      if (isBlocked) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      return getMemberById(id);
    },

    async resetUserPassword(id, passwordHash) {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(passwordHash, id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      return getMemberById(id);
    },

    async deleteTeamMember(id) {
      const uid = Number(id);
      db.exec('BEGIN;');
      try {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
        db.prepare('DELETE FROM leader_localities WHERE leader_id = ?').run(uid);
        db.prepare('UPDATE users SET coordinator_id = NULL WHERE coordinator_id = ?').run(uid);
        const result = db.prepare('DELETE FROM users WHERE id = ?').run(uid);
        db.exec('COMMIT;');
        return result.changes > 0;
      } catch (error) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
        throw error;
      }
    },

    async setCoordinatorMunicipalities(coordId, municipalityIds) {
      const uniqueIds = [...new Set((municipalityIds || []).map(Number).filter(Boolean))];
      const primaryId = uniqueIds[0] || null;
      db.exec('BEGIN;');
      try {
        db.prepare('UPDATE users SET municipality_id = ? WHERE id = ?').run(primaryId, Number(coordId));
        db.prepare('DELETE FROM coordinator_municipalities WHERE coordinator_id = ?').run(Number(coordId));
        const insertMuni = db.prepare('INSERT OR IGNORE INTO coordinator_municipalities (coordinator_id, municipality_id) VALUES (?, ?)');
        for (const mid of uniqueIds) insertMuni.run(Number(coordId), mid);
        db.exec('COMMIT;');
      } catch (error) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
        throw error;
      }
      return getMemberById(coordId);
    },

    async setCoordinatorMunicipality(coordId, municipalityId) {
      return this.setCoordinatorMunicipalities(coordId, municipalityId ? [municipalityId] : []);
    },

    async getCoordinatorMunicipalities(coordId) {
      return getCoordinatorMunicipalities(coordId);
    },

    async getLeaderLocalities(leaderId) {
      return getLeaderLocalities(leaderId);
    },

    async replaceLeaderLocalities(leaderId, localityIds) {
      db.exec('BEGIN;');
      try {
        db.prepare('DELETE FROM leader_localities WHERE leader_id = ?').run(leaderId);
        const insertLoc = db.prepare('INSERT INTO leader_localities (leader_id, locality_id) VALUES (?, ?)');
        for (const localityId of localityIds) insertLoc.run(leaderId, localityId);
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
      return getLeaderLocalities(leaderId);
    },

    async getSupervisorSummary(coordinatorId) {
      const coord = db.prepare('SELECT id, display_name AS displayName, username FROM users WHERE id = ?').get(coordinatorId);
      if (!coord) return null;
      const assignedMunicipalities = getCoordinatorMunicipalities(coordinatorId);
      return {
        id: Number(coord.id),
        displayName: coord.displayName,
        username: coord.username,
        municipalityId: assignedMunicipalities[0]?.id || null,
        municipalityName: assignedMunicipalities.length ? assignedMunicipalities.map((m) => m.name).join(', ') : null,
        municipalityIds: assignedMunicipalities.map((m) => m.id),
        assignedMunicipalities,
      };
    },

    async getApiConfigRaw() {
      return db.prepare('SELECT * FROM api_config WHERE id = 1').get() || null;
    },

    async saveApiConfig({ baseUrl, httpMethod, docParam, authType, authHeader, authToken, clearToken, timeoutMs }) {
      const existing = db.prepare('SELECT auth_token FROM api_config WHERE id = 1').get();
      const nextToken = authType === 'none'
        ? null
        : clearToken
          ? null
          : (authToken ? authToken : (existing?.auth_token || null));
      db.prepare(`
        INSERT INTO api_config (id, base_url, http_method, doc_param, auth_type, auth_header, auth_token, timeout_ms, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET
          base_url = excluded.base_url,
          http_method = excluded.http_method,
          doc_param = excluded.doc_param,
          auth_type = excluded.auth_type,
          auth_header = excluded.auth_header,
          auth_token = excluded.auth_token,
          timeout_ms = excluded.timeout_ms,
          updated_at = CURRENT_TIMESTAMP
      `).run(baseUrl, httpMethod, docParam, authType, authHeader || null, nextToken, timeoutMs);
      return db.prepare('SELECT * FROM api_config WHERE id = 1').get();
    },

    async saveApiTestResult({ status, httpCode, message, responsePreview }) {
      db.prepare(`
        UPDATE api_config
        SET last_test_status = ?, last_test_at = CURRENT_TIMESTAMP, last_test_http_code = ?, last_test_message = ?, last_test_response = ?
        WHERE id = 1
      `).run(status, httpCode, message, responsePreview);
      return db.prepare('SELECT * FROM api_config WHERE id = 1').get();
    },

    async recordApiUsage(userId, success = true) {
      db.prepare('INSERT INTO api_usage_logs (user_id, success) VALUES (?, ?)').run(userId, success ? 1 : 0);
    },

    async getApiUsageSummary() {
      const rows = db.prepare(`
        SELECT u.username, COUNT(l.id) AS queryCount
        FROM api_usage_logs l
        JOIN users u ON u.id = l.user_id
        GROUP BY u.id, u.username
        ORDER BY queryCount DESC, u.username COLLATE NOCASE
      `).all();
      const totalQueries = rows.reduce((sum, r) => sum + Number(r.queryCount), 0);
      return {
        totalQueries,
        byUser: rows.map((r) => ({ username: r.username, queryCount: Number(r.queryCount) })),
      };
    },

    async listSupporters(campaignId = null) {
      const where = campaignId ? 'WHERE s.campaign_id = ?' : '';
      const params = campaignId ? [Number(campaignId)] : [];
      return db.prepare(`
        SELECT s.*,
          m.name AS municipality_name,
          l.name AS locality_name,
          l.kind AS locality_kind,
          al.display_name AS assigned_leader_name,
          al.coordinator_id AS assigned_coordinator_id
        FROM supporters s
        LEFT JOIN municipalities m ON m.id = s.municipality_id
        LEFT JOIN localities l ON l.id = s.locality_id
        LEFT JOIN users al ON al.id = s.assigned_leader_id
        ${where}
        ORDER BY s.id DESC
      `).all(...params).map((r) => ({
        id: Number(r.id),
        campaignId: Number(r.campaign_id),
        documentNumber: r.document_number,
        fullName: r.full_name,
        phone: r.phone || null,
        municipalityId: r.municipality_id ? Number(r.municipality_id) : null,
        municipalityName: r.municipality_name || null,
        localityId: r.locality_id ? Number(r.locality_id) : null,
        localityName: r.locality_name || null,
        localityKind: r.locality_kind || null,
        pollingPlace: r.polling_place || null,
        pollingTable: r.polling_table || null,
        status: r.status,
        acceptedSupport: Boolean(r.accepted_support),
        acceptedByUserId: r.accepted_by_user_id ? Number(r.accepted_by_user_id) : null,
        acceptedByName: r.accepted_by_name,
        acceptedAt: r.accepted_at,
        registeredByUserId: r.registered_by_user_id ? Number(r.registered_by_user_id) : null,
        registeredByName: r.registered_by_name,
        assignedLeaderId: r.assigned_leader_id ? Number(r.assigned_leader_id) : null,
        assignedLeaderName: r.assigned_leader_name || null,
        assignedCoordinatorId: r.assigned_coordinator_id ? Number(r.assigned_coordinator_id) : null,
        apiLookupStatus: r.api_lookup_status || 'none',
        apiResultConfirmed: Boolean(r.api_result_confirmed),
        retiredByName: r.retired_by_name || null,
        retiredAt: r.retired_at || null,
        voted: Boolean(r.voted),
        votedByUserId: r.voted_by_user_id ? Number(r.voted_by_user_id) : null,
        votedByName: r.voted_by_name || null,
        votedAt: r.voted_at || null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
    },

    async findSupporterById(id) {
      const all = await this.listSupporters(null);
      return all.find((s) => s.id === Number(id)) || null;
    },

    async findSupporterByDocument(campaignId, documentNumber) {
      const row = db.prepare('SELECT id FROM supporters WHERE campaign_id = ? AND document_number = ? COLLATE NOCASE').get(Number(campaignId), String(documentNumber));
      return row ? this.findSupporterById(Number(row.id)) : null;
    },

    async createSupporter(payload) {
      const now = new Date().toISOString();
      try {
        const result = db.prepare(`
          INSERT INTO supporters (
            campaign_id, document_number, full_name, phone, municipality_id, locality_id,
            polling_place, polling_table, status, accepted_support, accepted_by_user_id,
            accepted_by_name, accepted_at, registered_by_user_id, registered_by_name,
            assigned_leader_id, api_lookup_status, api_result_confirmed, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          Number(payload.campaignId),
          payload.documentNumber,
          payload.fullName,
          payload.phone ?? null,
          payload.municipalityId ?? null,
          payload.localityId ?? null,
          payload.pollingPlace ?? null,
          payload.pollingTable ?? null,
          payload.status,
          payload.acceptedByUserId ?? null,
          payload.acceptedByName,
          now,
          payload.registeredByUserId ?? null,
          payload.registeredByName,
          payload.assignedLeaderId ?? null,
          payload.apiLookupStatus || 'none',
          payload.apiResultConfirmed ? 1 : 0,
          now,
          now,
        );
        return this.findSupporterById(Number(result.lastInsertRowid));
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) throw dupError();
        throw error;
      }
    },

    async updateSupporter(id, patch) {
      const now = new Date().toISOString();
      try {
        db.prepare(`
          UPDATE supporters
          SET document_number = ?, full_name = ?, phone = ?, municipality_id = ?, locality_id = ?,
              polling_place = ?, polling_table = ?, status = ?, api_lookup_status = ?, api_result_confirmed = ?,
              assigned_leader_id = ?, updated_at = ?
          WHERE id = ?
        `).run(
          patch.documentNumber,
          patch.fullName,
          patch.phone ?? null,
          patch.municipalityId ?? null,
          patch.localityId ?? null,
          patch.pollingPlace ?? null,
          patch.pollingTable ?? null,
          patch.status,
          patch.apiLookupStatus || 'none',
          patch.apiResultConfirmed ? 1 : 0,
          patch.assignedLeaderId ?? null,
          now,
          Number(id),
        );
        return this.findSupporterById(id);
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) throw dupError();
        throw error;
      }
    },

    async setSupporterStatus(id, status, actor = null) {
      const now = new Date().toISOString();
      const retiredByName = status === 'retired' ? (actor?.name || null) : null;
      const retiredAt = status === 'retired' ? now : null;
      db.prepare('UPDATE supporters SET status = ?, retired_by_name = ?, retired_at = ?, updated_at = ? WHERE id = ?')
        .run(status, retiredByName, retiredAt, now, Number(id));
      return this.findSupporterById(id);
    },

    async setSupporterVoted(id, voted, actor = null) {
      const now = new Date().toISOString();
      const isVoted = Boolean(voted);
      const byId = isVoted && actor?.userId ? Number(actor.userId) : null;
      const byName = isVoted ? (actor?.name || null) : null;
      const votedAt = isVoted ? now : null;
      db.prepare('UPDATE supporters SET voted = ?, voted_by_user_id = ?, voted_by_name = ?, voted_at = ?, updated_at = ? WHERE id = ?')
        .run(isVoted ? 1 : 0, byId, byName, votedAt, now, Number(id));
      return this.findSupporterById(id);
    },

    async recordAuditEvent({ campaignId = null, actorUserId = null, actorName, actorRole, action, entityType, entityId = null, summary, details = null }) {
      const now = new Date().toISOString();
      const result = db.prepare(`
        INSERT INTO audit_logs (campaign_id, actor_user_id, actor_name, actor_role, action, entity_type, entity_id, summary, details, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        campaignId ? Number(campaignId) : null,
        actorUserId ? Number(actorUserId) : null,
        String(actorName || 'Sistema'),
        String(actorRole || 'system'),
        String(action),
        String(entityType),
        entityId ? Number(entityId) : null,
        String(summary),
        details ? String(details) : null,
        now,
      );
      return {
        id: Number(result.lastInsertRowid),
        campaignId: campaignId ? Number(campaignId) : null,
        actorUserId: actorUserId ? Number(actorUserId) : null,
        actorName: String(actorName || 'Sistema'),
        actorRole: String(actorRole || 'system'),
        action: String(action),
        entityType: String(entityType),
        entityId: entityId ? Number(entityId) : null,
        summary: String(summary),
        details: details ? String(details) : null,
        createdAt: now,
      };
    },

    async listAuditLogs(campaignId = null, { limit = 150 } = {}) {
      const maxRows = Math.max(1, Math.min(500, Number(limit || 150)));
      const rows = campaignId
        ? db.prepare('SELECT * FROM audit_logs WHERE campaign_id = ? ORDER BY id DESC LIMIT ?').all(Number(campaignId), maxRows)
        : db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(maxRows);
      return rows.map((r) => ({
        id: Number(r.id),
        campaignId: r.campaign_id ? Number(r.campaign_id) : null,
        actorUserId: r.actor_user_id ? Number(r.actor_user_id) : null,
        actorName: r.actor_name,
        actorRole: r.actor_role,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id ? Number(r.entity_id) : null,
        summary: r.summary,
        details: r.details || null,
        createdAt: r.created_at,
      }));
    },

    async listPollingStations(campaignId = null) {
      const where = campaignId ? 'WHERE ps.campaign_id = ?' : '';
      const params = campaignId ? [Number(campaignId)] : [];
      return db.prepare(`
        SELECT ps.*, m.name AS municipality_name
        FROM polling_stations ps
        JOIN municipalities m ON m.id = ps.municipality_id
        ${where}
        ORDER BY m.name COLLATE NOCASE, ps.name COLLATE NOCASE
      `).all(...params).map((r) => ({
        id: Number(r.id),
        campaignId: Number(r.campaign_id),
        municipalityId: Number(r.municipality_id),
        municipalityName: r.municipality_name,
        name: r.name,
        tablesCount: Number(r.tables_count || 1),
        createdAt: r.created_at,
      }));
    },

    async findPollingStationById(id) {
      const r = db.prepare(`
        SELECT ps.*, m.name AS municipality_name
        FROM polling_stations ps
        JOIN municipalities m ON m.id = ps.municipality_id
        WHERE ps.id = ?
      `).get(Number(id));
      return r ? {
        id: Number(r.id),
        campaignId: Number(r.campaign_id),
        municipalityId: Number(r.municipality_id),
        municipalityName: r.municipality_name,
        name: r.name,
        tablesCount: Number(r.tables_count || 1),
        createdAt: r.created_at,
      } : null;
    },

    async createPollingStation({ campaignId, municipalityId, name, tablesCount }) {
      try {
        const res = db.prepare('INSERT INTO polling_stations (campaign_id, municipality_id, name, tables_count) VALUES (?, ?, ?, ?)')
          .run(Number(campaignId), Number(municipalityId), String(name), Number(tablesCount || 1));
        return this.findPollingStationById(Number(res.lastInsertRowid));
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) throw dupError();
        throw error;
      }
    },

    async deletePollingStation(id) {
      return db.prepare('DELETE FROM polling_stations WHERE id = ?').run(Number(id)).changes > 0;
    },

    async listWitnessAssignments(campaignId = null) {
      const where = campaignId ? 'WHERE wa.campaign_id = ?' : '';
      const params = campaignId ? [Number(campaignId)] : [];
      return db.prepare(`
        SELECT wa.*, u.display_name AS witness_name, u.username AS witness_username, m.name AS municipality_name
        FROM witness_assignments wa
        JOIN users u ON u.id = wa.witness_user_id
        LEFT JOIN municipalities m ON m.id = wa.municipality_id
        ${where}
        ORDER BY m.name COLLATE NOCASE, wa.polling_place COLLATE NOCASE, CAST(wa.polling_table AS INTEGER), wa.id ASC
      `).all(...params).map((r) => ({
        id: Number(r.id),
        campaignId: Number(r.campaign_id),
        witnessUserId: Number(r.witness_user_id),
        witnessName: r.witness_name,
        witnessUsername: r.witness_username,
        stationId: r.station_id ? Number(r.station_id) : null,
        municipalityId: r.municipality_id ? Number(r.municipality_id) : null,
        municipalityName: r.municipality_name || null,
        pollingPlace: r.polling_place,
        pollingTable: r.polling_table,
        attendanceStatus: r.attendance_status,
        attendanceUpdatedByName: r.attendance_updated_by_name || null,
        attendanceUpdatedAt: r.attendance_updated_at || null,
        active: Boolean(r.active),
        assignedAt: r.assigned_at,
      }));
    },

    async getWitnessAssignment(witnessUserId) {
      const all = await this.listWitnessAssignments(null);
      return all.find((w) => w.witnessUserId === Number(witnessUserId)) || null;
    },

    async assignWitnessToTable({ campaignId, witnessUserId, stationId, municipalityId, pollingPlace, pollingTable }) {
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO witness_assignments (
          campaign_id, witness_user_id, station_id, municipality_id, polling_place, polling_table,
          attendance_status, attendance_updated_by_name, attendance_updated_at, active, assigned_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, 1, ?)
        ON CONFLICT(campaign_id, witness_user_id) DO UPDATE SET
          station_id = excluded.station_id,
          municipality_id = excluded.municipality_id,
          polling_place = excluded.polling_place,
          polling_table = excluded.polling_table,
          attendance_status = 'pending',
          attendance_updated_by_name = NULL,
          attendance_updated_at = NULL,
          active = 1,
          assigned_at = excluded.assigned_at
      `).run(Number(campaignId), Number(witnessUserId), stationId ? Number(stationId) : null, municipalityId ? Number(municipalityId) : null, pollingPlace, pollingTable, now);
      return this.getWitnessAssignment(witnessUserId);
    },

    async updateWitnessAttendance(witnessUserId, attendanceStatus, actor = null) {
      const now = new Date().toISOString();
      const active = attendanceStatus === 'absent' ? 0 : 1;
      db.prepare('UPDATE witness_assignments SET attendance_status = ?, attendance_updated_by_name = ?, attendance_updated_at = ?, active = ? WHERE witness_user_id = ?')
        .run(attendanceStatus, actor?.name || null, now, active, Number(witnessUserId));
      return this.getWitnessAssignment(witnessUserId);
    },

    async close() {
      db.close();
    },
  };
}

const escapeLike = (value) => String(value).replace(/[\\%_*]/g, '\\$&');
const byName = (a, b) => a.name.localeCompare(b.name, 'es-CO', { sensitivity: 'base' });
const byDisplayName = (a, b) => a.display_name.localeCompare(b.display_name, 'es-CO', { sensitivity: 'base' });

export function createSupabaseRestStore({ url, secretKey, fetchImpl = fetch }) {
  const restBase = `${url.replace(/\/$/, '')}/rest/v1`;

  async function request(path, { method = 'GET', body, prefer, headers = {} } = {}) {
    const res = await fetchImpl(`${restBase}${path}`, {
      method,
      cache: 'no-store',
      headers: {
        apikey: secretKey,
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(prefer ? { Prefer: prefer } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      if (res.status === 409 || data?.code === '23505') throw dupError();
      const err = new Error(data?.message || `Supabase error (${res.status})`);
      err.status = res.status;
      err.code = data?.code;
      throw err;
    }
    return { data, headers: res.headers };
  }

  async function selectAll(path) {
    const { data } = await request(path);
    return Array.isArray(data) ? data : [];
  }

  async function selectOne(path) {
    const rows = await selectAll(path);
    return rows[0] || null;
  }

  async function assembleMembers(userRows) {
    if (!userRows.length) return [];
    const [munis, locs, assignments, coordMuniRows] = await Promise.all([
      selectAll('/municipalities?select=id,name'),
      selectAll('/localities?select=id,municipality_id,name,kind'),
      selectAll('/leader_localities?select=leader_id,locality_id'),
      selectAll('/coordinator_municipalities?select=coordinator_id,municipality_id').catch(() => []),
    ]);
    const muniById = new Map(munis.map((m) => [Number(m.id), { id: Number(m.id), name: m.name }]));
    const locById = new Map(locs.map((l) => [Number(l.id), {
      id: Number(l.id),
      municipalityId: Number(l.municipality_id),
      municipalityName: muniById.get(Number(l.municipality_id))?.name || '',
      name: l.name,
      kind: l.kind,
    }]));

    const missingCoordIds = [...new Set(userRows.map((u) => u.coordinator_id).filter(Boolean).map(Number))];
    const coordById = new Map(userRows.map((u) => [Number(u.id), u]));
    const toFetch = missingCoordIds.filter((cid) => !coordById.has(cid));
    if (toFetch.length) {
      const coords = await selectAll(`/users?id=in.(${toFetch.join(',')})&select=id,display_name`);
      for (const c of coords) coordById.set(Number(c.id), c);
    }

    const munisByCoord = new Map();
    for (const row of coordMuniRows) {
      const cid = Number(row.coordinator_id);
      const mid = Number(row.municipality_id);
      if (!muniById.has(mid)) continue;
      if (!munisByCoord.has(cid)) munisByCoord.set(cid, []);
      munisByCoord.get(cid).push(mid);
    }

    const locsByLeader = new Map();
    for (const row of assignments) {
      const lid = Number(row.leader_id);
      const loc = locById.get(Number(row.locality_id));
      if (!loc) continue;
      if (!locsByLeader.has(lid)) locsByLeader.set(lid, []);
      locsByLeader.get(lid).push(loc);
    }

    return userRows.map((rawUser) => {
      const u = withUserFallbacks(rawUser);
      const id = Number(u.id);
      const primaryColId = u.municipality_id ? Number(u.municipality_id) : null;
      let muniIds = [];
      if (u.role === 'coordinator') {
        const fromFallback = fallbackCoordinatorMunis.get(id);
        const fromTable = munisByCoord.get(id);
        const rawIds = fromFallback?.length ? fromFallback : (fromTable?.length ? fromTable : (primaryColId ? [primaryColId] : []));
        muniIds = [...new Set(rawIds.map(Number))].filter((mid) => muniById.has(mid));
      }
      const assignedMunicipalities = muniIds.map((mid) => muniById.get(mid)).sort(byName);
      const municipalityId = assignedMunicipalities[0]?.id || primaryColId || null;
      const municipalityName = assignedMunicipalities.length
        ? assignedMunicipalities.map((m) => m.name).join(', ')
        : (municipalityId ? (muniById.get(municipalityId)?.name || null) : null);
      const coordinatorId = u.coordinator_id ? Number(u.coordinator_id) : null;
      const leaderLocs = u.role === 'leader' ? [...(locsByLeader.get(id) || [])].sort(byName) : [];
      return {
        id,
        displayName: u.display_name,
        username: u.username,
        role: u.role,
        blocked: Boolean(u.blocked),
        mustChangePassword: Boolean(u.must_change_password),
        campaignId: u.campaign_id ? Number(u.campaign_id) : null,
        documentNumber: u.document_number || null,
        phone: u.phone || null,
        goalTarget: Number(u.goal_target || 0),
        municipalityId,
        municipalityName,
        municipalityIds: assignedMunicipalities.map((m) => m.id),
        assignedMunicipalities,
        coordinatorId,
        coordinatorName: coordinatorId ? (coordById.get(coordinatorId)?.display_name || null) : null,
        localities: leaderLocs,
      };
    });
  }

  async function getMemberById(id) {
    const row = await selectOne(`/users?id=eq.${Number(id)}&select=*&limit=1`);
    if (!row) return null;
    const [member] = await assembleMembers([row]);
    return member || null;
  }

  async function getAccountState(role, campaignId = null) {
    let user = null;
    const cols = 'id,display_name,username,blocked,must_change_password,campaign_id,document_number,phone,goal_target';
    const midCols = 'id,display_name,username,blocked,must_change_password,campaign_id';
    const baseCols = 'id,display_name,username,blocked,must_change_password';
    const isMissingCol = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /campaign_id|document_number|phone|goal_target/i.test(err?.message || '');
    const filter = campaignId ? `&campaign_id=eq.${Number(campaignId)}` : '';
    try {
      user = await selectOne(`/users?role=eq.${encodeURIComponent(role)}${filter}&select=${cols}&limit=1`);
    } catch (error) {
      if (!isMissingCol(error)) throw error;
      try {
        user = await selectOne(`/users?role=eq.${encodeURIComponent(role)}${filter}&select=${midCols}&limit=1`);
      } catch (err2) {
        if (!isMissingCol(err2)) throw err2;
        user = await selectOne(`/users?role=eq.${encodeURIComponent(role)}&select=${baseCols}&limit=1`);
      }
    }
    const mergedUser = user ? withUserFallbacks(user) : null;
    return mergedUser
      ? {
          id: Number(mergedUser.id),
          display_name: mergedUser.display_name,
          username: mergedUser.username,
          campaignId: mergedUser.campaign_id ? Number(mergedUser.campaign_id) : null,
          documentNumber: mergedUser.document_number || null,
          phone: mergedUser.phone || null,
          goalTarget: Number(mergedUser.goal_target || 0),
          blocked: Boolean(mergedUser.blocked),
          mustChangePassword: Boolean(mergedUser.must_change_password),
        }
      : null;
  }

  async function getLeaderLocalities(leaderId) {
    const [assignments, locs, munis] = await Promise.all([
      selectAll(`/leader_localities?leader_id=eq.${Number(leaderId)}&select=locality_id`),
      selectAll('/localities?select=id,municipality_id,name,kind'),
      selectAll('/municipalities?select=id,name'),
    ]);
    const muniMap = new Map(munis.map((m) => [Number(m.id), m.name]));
    const allowedIds = new Set(assignments.map((a) => Number(a.locality_id)));
    return locs
      .filter((l) => allowedIds.has(Number(l.id)))
      .map((l) => ({
        id: Number(l.id),
        municipalityId: Number(l.municipality_id),
        municipalityName: muniMap.get(Number(l.municipality_id)) || '',
        name: l.name,
        kind: l.kind,
      }))
      .sort(byName);
  }

  const fallbackUserSuspensions = new Map();
  const fallbackMemberProfiles = new Map();
  const fallbackCampaignSuspensions = new Map();
  const fallbackCoordinatorMunis = new Map();
  const fallbackSupporters = new Map();
  let fallbackSupporterSeq = 1;
  const fallbackSweepState = new Map();
  const fallbackAuditLogs = [];
  let fallbackAuditSeq = 1;
  const fallbackStations = new Map();
  let fallbackStationSeq = 1;
  const fallbackWitnessAssignments = new Map();
  let fallbackWitnessSeq = 1;
  const isMissingSupportersTable = (err) => err?.code === '42P01' || err?.code === 'PGRST205' || /supporters/i.test(err?.message || '');
  const isMissingSweepCols = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /voted/i.test(err?.message || '');
  const isMissingStationsTable = (err) => err?.code === '42P01' || err?.code === 'PGRST205' || /polling_stations/i.test(err?.message || '');
  const isMissingWitnessTable = (err) => err?.code === '42P01' || err?.code === 'PGRST205' || /witness_assignments/i.test(err?.message || '');
  const isMissingAuditTable = (err) => err?.code === '42P01' || err?.code === 'PGRST205' || /audit_logs/i.test(err?.message || '');
  const withUserFallbacks = (u) => {
    if (!u) return null;
    const uid = Number(u.id);
    const prof = fallbackMemberProfiles.get(uid);
    const withProfile = prof
      ? {
          ...u,
          campaign_id: u.campaign_id ?? prof.campaignId ?? null,
          document_number: u.document_number ?? prof.documentNumber ?? null,
          phone: u.phone ?? prof.phone ?? null,
          goal_target: u.goal_target !== undefined && u.goal_target !== null ? u.goal_target : (prof.goalTarget ?? 0),
        }
      : u;
    if (!withProfile.blocked) return withProfile;
    const fb = fallbackUserSuspensions.get(uid);
    return {
      ...withProfile,
      blocked_by_name: withProfile.blocked_by_name || fb?.name || null,
      blocked_by_role: withProfile.blocked_by_role || fb?.role || null,
      blocked_by_username: withProfile.blocked_by_username || fb?.username || null,
    };
  };
  const withUserSuspensionFallback = withUserFallbacks;
  const withCampaignSuspensionFallback = (c) => {
    if (!c) return null;
    if (c.status !== 'suspended') return c;
    const fb = fallbackCampaignSuspensions.get(Number(c.id));
    return {
      ...c,
      suspended_by_name: c.suspended_by_name || fb?.name || null,
      suspended_by_role: c.suspended_by_role || fb?.role || null,
    };
  };

  return {
    kind: 'supabase',
    db: null,

    async ensureBootstrapAdmin({ username, passwordHash }) {
      const existing = await selectOne('/users?role=eq.global_admin&select=id&limit=1');
      if (existing) return false;
      try {
        await request('/users', {
          method: 'POST',
          prefer: 'return=representation',
          body: {
            display_name: 'Admin global',
            username,
            role: 'global_admin',
            password_hash: passwordHash,
            blocked: false,
            must_change_password: false,
          },
        });
        return true;
      } catch (error) {
        if (error.code === 'DUPLICATE') return false;
        throw error;
      }
    },

    async findUserByUsername(username) {
      const rows = await selectAll(`/users?username=ilike.${encodeURIComponent(escapeLike(username))}&select=*`);
      const match = rows.find((u) => u.username.toLowerCase() === username.toLowerCase()) || null;
      return withUserSuspensionFallback(match);
    },

    async findUserById(id) {
      return withUserSuspensionFallback(await selectOne(`/users?id=eq.${Number(id)}&select=*&limit=1`));
    },

    async getAccountState(role, campaignId = null) {
      return getAccountState(role, campaignId);
    },

    async createSession({ tokenHash, userId, csrfToken, expiresAt }) {
      await request('/sessions', {
        method: 'POST',
        prefer: 'return=minimal',
        body: { token_hash: tokenHash, user_id: userId, csrf_token: csrfToken, expires_at: expiresAt },
      });
    },

    async getSessionRow(tokenHash) {
      const row = await selectOne(`/sessions?token_hash=eq.${encodeURIComponent(tokenHash)}&select=csrf_token,expires_at,user:users(*)&limit=1`);
      if (!row?.user) return null;
      const mergedUser = withUserFallbacks(row.user);
      return {
        ...mergedUser,
        id: Number(mergedUser.id),
        csrf_token: row.csrf_token,
        expires_at: Number(row.expires_at),
      };
    },

    async deleteSession(tokenHash) {
      await request(`/sessions?token_hash=eq.${encodeURIComponent(tokenHash)}`, { method: 'DELETE' });
    },

    async deleteUserSessions(userId, exceptTokenHash = null) {
      const filter = exceptTokenHash
        ? `/sessions?user_id=eq.${Number(userId)}&token_hash=neq.${encodeURIComponent(exceptTokenHash)}`
        : `/sessions?user_id=eq.${Number(userId)}`;
      await request(filter, { method: 'DELETE' });
    },

    async deleteSessionsByRole(role) {
      const user = await selectOne(`/users?role=eq.${encodeURIComponent(role)}&select=id&limit=1`);
      if (user) await request(`/sessions?user_id=eq.${Number(user.id)}`, { method: 'DELETE' });
    },

    async deleteNonAdminSessions(campaignId = null) {
      const filter = campaignId ? `&campaign_id=eq.${Number(campaignId)}` : '';
      const users = await selectAll(`/users?role=neq.global_admin${filter}&select=id`);
      if (!users.length) return;
      for (let i = 0; i < users.length; i += 100) {
        const ids = users.slice(i, i + 100).map((u) => Number(u.id)).join(',');
        await request(`/sessions?user_id=in.(${ids})`, { method: 'DELETE' });
      }
    },

    async updateUserPassword(userId, passwordHash, mustChangePassword) {
      await request(`/users?id=eq.${Number(userId)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { password_hash: passwordHash, must_change_password: Boolean(mustChangePassword) },
      });
    },

    async updateSessionCsrf(tokenHash, csrfToken) {
      await request(`/sessions?token_hash=eq.${encodeURIComponent(tokenHash)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { csrf_token: csrfToken },
      });
    },

    async listCampaigns() {
      const fullCols = 'id,name,candidate_name,candidate_document,candidate_phone,scope_type,department,municipality,status,suspended_by_name,suspended_by_role,created_at';
      const midCols = 'id,name,candidate_name,candidate_document,candidate_phone,scope_type,department,municipality,status,created_at';
      const baseCols = 'id,name,scope_type,department,municipality,created_at';
      const isMissingCol = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /status|candidate_|suspended_by_/i.test(err?.message || '');
      try {
        const rows = await selectAll(`/campaigns?select=${fullCols}&order=id.asc`);
        return rows.map((row) => withCampaignSuspensionFallback({ ...row, id: Number(row.id), status: row.status || 'active' }));
      } catch (error) {
        if (!isMissingCol(error)) throw error;
        try {
          const rows = await selectAll(`/campaigns?select=${midCols}&order=id.asc`);
          return rows.map((row) => withCampaignSuspensionFallback({ ...row, id: Number(row.id), status: row.status || 'active' }));
        } catch (err2) {
          if (!isMissingCol(err2)) throw err2;
          const rows = await selectAll(`/campaigns?select=${baseCols}&order=id.asc`);
          return rows.map((row) => withCampaignSuspensionFallback({ ...row, id: Number(row.id), candidate_name: null, candidate_document: null, candidate_phone: null, status: 'active' }));
        }
      }
    },

    async getCampaign() {
      const fullCols = 'id,name,candidate_name,candidate_document,candidate_phone,scope_type,department,municipality,status,suspended_by_name,suspended_by_role,created_at';
      const midCols = 'id,name,candidate_name,candidate_document,candidate_phone,scope_type,department,municipality,status,created_at';
      const baseCols = 'id,name,scope_type,department,municipality,created_at';
      const isMissingCol = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /status|candidate_|suspended_by_/i.test(err?.message || '');
      let row = null;
      try {
        row = await selectOne(`/campaigns?id=eq.1&select=${fullCols}&limit=1`);
      } catch (error) {
        if (!isMissingCol(error)) throw error;
        try {
          row = await selectOne(`/campaigns?id=eq.1&select=${midCols}&limit=1`);
        } catch (err2) {
          if (!isMissingCol(err2)) throw err2;
          row = await selectOne(`/campaigns?id=eq.1&select=${baseCols}&limit=1`);
        }
      }
      if (row) {
        return withCampaignSuspensionFallback({
          ...row,
          id: row.id ? Number(row.id) : 1,
          candidate_name: row.candidate_name ?? null,
          candidate_document: row.candidate_document ?? null,
          candidate_phone: row.candidate_phone ?? null,
          status: row.status || 'active',
        });
      }
      const all = await this.listCampaigns();
      return all[0] || null;
    },

    async findCampaignById(id) {
      const cid = Number(id);
      const fullCols = 'id,name,candidate_name,candidate_document,candidate_phone,scope_type,department,municipality,status,suspended_by_name,suspended_by_role,created_at';
      const midCols = 'id,name,candidate_name,candidate_document,candidate_phone,scope_type,department,municipality,status,created_at';
      const baseCols = 'id,name,scope_type,department,municipality,created_at';
      const isMissingCol = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /status|candidate_|suspended_by_/i.test(err?.message || '');
      try {
        const row = await selectOne(`/campaigns?id=eq.${cid}&select=${fullCols}&limit=1`);
        return row ? withCampaignSuspensionFallback({ ...row, id: Number(row.id), status: row.status || 'active' }) : null;
      } catch (error) {
        if (!isMissingCol(error)) throw error;
        try {
          const row = await selectOne(`/campaigns?id=eq.${cid}&select=${midCols}&limit=1`);
          return row ? withCampaignSuspensionFallback({ ...row, id: Number(row.id), status: row.status || 'active' }) : null;
        } catch (err2) {
          if (!isMissingCol(err2)) throw err2;
          const row = await selectOne(`/campaigns?id=eq.${cid}&select=${baseCols}&limit=1`);
          return row ? withCampaignSuspensionFallback({ ...row, id: Number(row.id), candidate_name: null, candidate_document: null, candidate_phone: null, status: 'active' }) : null;
        }
      }
    },

    async createCampaign({ name, candidateName = null, candidateDocument = null, candidatePhone = null, scopeType, department, municipality }) {
      const existing = await this.listCampaigns();
      const nextId = existing.length ? Math.max(...existing.map((c) => Number(c.id))) + 1 : 1;
      const isMissingCol = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /status|candidate_/i.test(err?.message || '');
      let data;
      let schemaPendingMigration = false;
      try {
        ({ data } = await request('/campaigns', {
          method: 'POST',
          prefer: 'return=representation',
          body: {
            id: nextId,
            name,
            candidate_name: candidateName,
            candidate_document: candidateDocument,
            candidate_phone: candidatePhone,
            scope_type: scopeType,
            department,
            municipality,
            status: 'active',
          },
        }));
      } catch (error) {
        if (!isMissingCol(error)) throw error;
        schemaPendingMigration = true;
        ({ data } = await request('/campaigns', {
          method: 'POST',
          prefer: 'return=representation',
          body: { id: nextId, name, scope_type: scopeType, department, municipality },
        }));
      }
      if (scopeType === 'municipality' && municipality) {
        try {
          await request('/municipalities', {
            method: 'POST',
            prefer: 'return=minimal',
            body: { name: municipality },
          });
        } catch (error) {
          if (error.code !== 'DUPLICATE') throw error;
        }
      }
      const row = Array.isArray(data) ? data[0] : data;
      return {
        id: Number(row.id || nextId),
        name: row.name,
        candidate_name: row.candidate_name ?? candidateName ?? null,
        candidate_document: row.candidate_document ?? candidateDocument ?? null,
        candidate_phone: row.candidate_phone ?? candidatePhone ?? null,
        scope_type: row.scope_type,
        department: row.department,
        municipality: row.municipality,
        status: row.status || 'active',
        created_at: row.created_at,
        schemaPendingMigration,
      };
    },

    async updateCampaign(id, { name, candidateName = null, candidateDocument = null, candidatePhone = null, scopeType, department, municipality }) {
      const cid = Number(id);
      const isMissingCol = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /candidate_/i.test(err?.message || '');
      let data;
      let schemaPendingMigration = false;
      try {
        ({ data } = await request(`/campaigns?id=eq.${cid}`, {
          method: 'PATCH',
          prefer: 'return=representation',
          body: {
            name,
            candidate_name: candidateName,
            candidate_document: candidateDocument,
            candidate_phone: candidatePhone,
            scope_type: scopeType,
            department,
            municipality,
          },
        }));
      } catch (error) {
        if (!isMissingCol(error)) throw error;
        schemaPendingMigration = true;
        ({ data } = await request(`/campaigns?id=eq.${cid}`, {
          method: 'PATCH',
          prefer: 'return=representation',
          body: { name, scope_type: scopeType, department, municipality },
        }));
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) return null;
      if (scopeType === 'municipality' && municipality) {
        try {
          await request('/municipalities', {
            method: 'POST',
            prefer: 'return=minimal',
            body: { name: municipality },
          });
        } catch (error) {
          if (error.code !== 'DUPLICATE') throw error;
        }
      }
      return {
        id: Number(row.id),
        name: row.name,
        candidate_name: row.candidate_name ?? candidateName ?? null,
        candidate_document: row.candidate_document ?? candidateDocument ?? null,
        candidate_phone: row.candidate_phone ?? candidatePhone ?? null,
        scope_type: row.scope_type,
        department: row.department,
        municipality: row.municipality,
        status: row.status || 'active',
        created_at: row.created_at,
        schemaPendingMigration,
      };
    },

    async setCampaignSuspended(id, suspended, actor = null) {
      const cid = Number(id);
      const status = suspended ? 'suspended' : 'active';
      const byName = suspended ? (actor?.name || 'Admin global') : null;
      const byRole = suspended ? (actor?.role || 'global_admin') : null;
      if (suspended) fallbackCampaignSuspensions.set(cid, { name: byName, role: byRole });
      else fallbackCampaignSuspensions.delete(cid);

      const isMissingStatus = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /\bstatus\b/i.test(err?.message || '');
      const isMissingActor = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /suspended_by_/i.test(err?.message || '');
      let data;
      try {
        ({ data } = await request(`/campaigns?id=eq.${cid}`, {
          method: 'PATCH',
          prefer: 'return=representation',
          body: { status, suspended_by_name: byName, suspended_by_role: byRole },
        }));
      } catch (error) {
        if (isMissingActor(error)) {
          try {
            ({ data } = await request(`/campaigns?id=eq.${cid}`, {
              method: 'PATCH',
              prefer: 'return=representation',
              body: { status },
            }));
          } catch (err2) {
            if (isMissingStatus(err2)) {
              const hint = new Error('Aplica la migración supabase/migrations/004_campaign_management.sql en Supabase para suspender campañas.');
              hint.status = 409;
              throw hint;
            }
            throw err2;
          }
        } else if (isMissingStatus(error)) {
          const hint = new Error('Aplica la migración supabase/migrations/004_campaign_management.sql en Supabase para suspender campañas.');
          hint.status = 409;
          throw hint;
        } else {
          throw error;
        }
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) return null;
      if (suspended) await this.deleteNonAdminSessions(Number(id));
      return withCampaignSuspensionFallback({
        id: Number(row.id),
        name: row.name,
        scope_type: row.scope_type,
        department: row.department,
        municipality: row.municipality,
        status: row.status || status,
        suspended_by_name: row.suspended_by_name ?? byName,
        suspended_by_role: row.suspended_by_role ?? byRole,
        created_at: row.created_at,
      });
    },

    async deleteCampaign(id) {
      const cid = Number(id);
      try {
        await request(`/users?campaign_id=eq.${cid}`, { method: 'DELETE', prefer: 'return=minimal' });
      } catch (error) {
        if (!(error.code === '42703' || error.code === 'PGRST204' || /campaign_id/i.test(error.message))) throw error;
      }
      const { data } = await request(`/campaigns?id=eq.${cid}`, {
        method: 'DELETE',
        prefer: 'return=representation',
      });
      return Array.isArray(data) ? data.length > 0 : Boolean(data);
    },

    async createUser({ displayName, username, role, passwordHash, mustChangePassword = true, municipalityId = null, municipalityIds = null, coordinatorId = null, campaignId = null, documentNumber = null, phone = null, goalTarget = 0 }) {
      const muniIds = Array.isArray(municipalityIds)
        ? [...new Set(municipalityIds.map(Number).filter(Boolean))]
        : (municipalityId ? [Number(municipalityId)] : []);
      const primaryMuniId = muniIds[0] || null;
      const baseBody = {
        display_name: displayName,
        username,
        role,
        password_hash: passwordHash,
        must_change_password: Boolean(mustChangePassword),
        municipality_id: primaryMuniId,
        coordinator_id: coordinatorId,
      };
      const fullBody = {
        ...baseBody,
        ...(campaignId !== null ? { campaign_id: Number(campaignId) } : {}),
        document_number: documentNumber,
        phone,
        goal_target: Number(goalTarget || 0),
      };
      const isMissingCol = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /campaign_id|document_number|phone|goal_target/i.test(err?.message || '');
      let data;
      let usedProfileFallback = false;
      try {
        ({ data } = await request('/users', {
          method: 'POST',
          prefer: 'return=representation',
          body: fullBody,
        }));
      } catch (error) {
        if (!isMissingCol(error)) throw error;
        usedProfileFallback = true;
        ({ data } = await request('/users', {
          method: 'POST',
          prefer: 'return=representation',
          body: campaignId !== null ? { ...baseBody, campaign_id: Number(campaignId) } : baseBody,
        }).catch((err2) => {
          if (!isMissingCol(err2)) throw err2;
          return request('/users', {
            method: 'POST',
            prefer: 'return=representation',
            body: baseBody,
          });
        }));
      }
      const created = Array.isArray(data) ? data[0] : data;
      const createdId = Number(created.id);
      if (usedProfileFallback) {
        fallbackMemberProfiles.set(createdId, {
          campaignId: created.campaign_id ? Number(created.campaign_id) : (campaignId !== null ? Number(campaignId) : null),
          documentNumber: documentNumber ?? null,
          phone: phone ?? null,
          goalTarget: Number(goalTarget || 0),
        });
      } else {
        fallbackMemberProfiles.delete(createdId);
      }
      if (role === 'coordinator' && muniIds.length) {
        fallbackCoordinatorMunis.set(createdId, muniIds);
        try {
          await request('/coordinator_municipalities', {
            method: 'POST',
            prefer: 'resolution=ignore-duplicates,return=minimal',
            body: muniIds.map((mid) => ({ coordinator_id: createdId, municipality_id: mid })),
          });
        } catch { /* fallback map handles unmigrated schemas */ }
      }
      return getMemberById(createdId);
    },

    async attachUserToCampaign(userId, campaignId) {
      const uid = Number(userId);
      const cid = Number(campaignId);
      try {
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { campaign_id: cid },
        });
      } catch (error) {
        if (!(error.code === '42703' || error.code === 'PGRST204' || /campaign_id/i.test(error.message))) throw error;
        const prev = fallbackMemberProfiles.get(uid) || {};
        fallbackMemberProfiles.set(uid, { ...prev, campaignId: cid });
      }
    },

    async setRoleBlocked(role, blocked, actor = null) {
      const isBlocked = Boolean(blocked);
      const byName = isBlocked ? (actor?.name || null) : null;
      const byRole = isBlocked ? (actor?.role || null) : null;
      const byUsername = isBlocked ? (actor?.username || null) : null;
      const rows = await selectAll(`/users?role=eq.${encodeURIComponent(role)}&select=id`);
      rows.forEach((r) => {
        if (isBlocked) fallbackUserSuspensions.set(Number(r.id), { name: byName, role: byRole, username: byUsername });
        else fallbackUserSuspensions.delete(Number(r.id));
      });
      try {
        await request(`/users?role=eq.${encodeURIComponent(role)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: {
            blocked: isBlocked,
            blocked_by_name: byName,
            blocked_by_role: byRole,
            blocked_by_username: byUsername,
          },
        });
      } catch (error) {
        if (!(error.code === '42703' || error.code === 'PGRST204' || /blocked_by_/i.test(error.message || ''))) throw error;
        await request(`/users?role=eq.${encodeURIComponent(role)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { blocked: isBlocked },
        });
      }
      if (isBlocked) await this.deleteSessionsByRole(role);
      return getAccountState(role);
    },

    async resetRolePassword(role, passwordHash) {
      await request(`/users?role=eq.${encodeURIComponent(role)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { password_hash: passwordHash, must_change_password: true },
      });
      await this.deleteSessionsByRole(role);
      return getAccountState(role);
    },

    async listSystemAccounts() {
      let rows;
      try {
        rows = await selectAll('/users?select=id,display_name,username,role,blocked,must_change_password,campaign_id,coordinator_id,created_at');
      } catch (error) {
        if (error.code === '42703' || error.code === 'PGRST204' || /campaign_id/i.test(error.message)) {
          rows = await selectAll('/users?select=id,display_name,username,role,blocked,must_change_password,coordinator_id,created_at');
        } else {
          throw error;
        }
      }
      return rows
        .map((raw) => withUserFallbacks(raw))
        .sort((a, b) => (ROLE_ORDER[a.role] - ROLE_ORDER[b.role]) || byDisplayName(a, b))
        .map((u) => ({
          id: Number(u.id),
          displayName: u.display_name,
          username: u.username,
          role: u.role,
          campaignId: u.campaign_id ? Number(u.campaign_id) : null,
          coordinatorId: u.coordinator_id ? Number(u.coordinator_id) : null,
          blocked: Boolean(u.blocked),
          mustChangePassword: Boolean(u.must_change_password),
          createdAt: u.created_at,
        }));
    },

    async getTerritoryCounts() {
      const [munis, locs] = await Promise.all([
        selectAll('/municipalities?select=id'),
        selectAll('/localities?select=id'),
      ]);
      return { municipalities: munis.length, localities: locs.length };
    },

    async listMunicipalities() {
      const rows = await selectAll('/municipalities?select=id,name');
      return rows.map((m) => ({ id: Number(m.id), name: m.name })).sort(byName);
    },

    async findMunicipalityById(id) {
      const row = await selectOne(`/municipalities?id=eq.${Number(id)}&select=id,name&limit=1`);
      return row ? { id: Number(row.id), name: row.name } : null;
    },

    async createMunicipality(name) {
      const { data } = await request('/municipalities', {
        method: 'POST',
        prefer: 'return=representation',
        body: { name },
      });
      const row = Array.isArray(data) ? data[0] : data;
      return { id: Number(row.id), name: row.name };
    },

    async listLocalities(municipalityId = null) {
      const [munis, locs] = await Promise.all([
        selectAll('/municipalities?select=id,name'),
        selectAll(municipalityId ? `/localities?municipality_id=eq.${Number(municipalityId)}&select=id,municipality_id,name,kind` : '/localities?select=id,municipality_id,name,kind'),
      ]);
      const muniMap = new Map(munis.map((m) => [Number(m.id), m.name]));
      return locs
        .map((l) => ({
          id: Number(l.id),
          municipalityId: Number(l.municipality_id),
          municipalityName: muniMap.get(Number(l.municipality_id)) || '',
          name: l.name,
          kind: l.kind,
        }))
        .sort((a, b) => a.municipalityName.localeCompare(b.municipalityName, 'es-CO', { sensitivity: 'base' }) || byName(a, b));
    },

    async findLocalityById(id) {
      const row = await selectOne(`/localities?id=eq.${Number(id)}&select=id,municipality_id&limit=1`);
      return row ? { id: Number(row.id), municipality_id: Number(row.municipality_id) } : null;
    },

    async createLocality({ municipalityId, name, kind }) {
      const muni = await this.findMunicipalityById(municipalityId);
      if (!muni) return null;
      const { data } = await request('/localities', {
        method: 'POST',
        prefer: 'return=representation',
        body: { municipality_id: municipalityId, name, kind },
      });
      const row = Array.isArray(data) ? data[0] : data;
      return { id: Number(row.id), municipalityId, municipalityName: muni.name, name: row.name, kind: row.kind };
    },

    async getMemberById(id) {
      return getMemberById(id);
    },

    async listTeam() {
      const rows = await selectAll('/users?role=in.(coordinator,leader,witness)&select=*');
      rows.sort((a, b) => (ROLE_ORDER[a.role] - ROLE_ORDER[b.role]) || byDisplayName(a, b));
      return assembleMembers(rows);
    },

    async listCoordinatorLeaders(coordinatorId) {
      const rows = await selectAll(`/users?role=eq.leader&coordinator_id=eq.${Number(coordinatorId)}&select=*`);
      rows.sort(byDisplayName);
      return assembleMembers(rows);
    },

    async updateTeamMember(id, { displayName, username, coordinatorId, documentNumber, phone, goalTarget }) {
      const baseBody = { display_name: displayName, username, coordinator_id: coordinatorId };
      const fullBody = {
        ...baseBody,
        document_number: documentNumber ?? null,
        phone: phone ?? null,
        goal_target: Number(goalTarget || 0),
      };
      const uid = Number(id);
      const isMissingCol = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /document_number|phone|goal_target/i.test(err?.message || '');
      try {
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: fullBody,
        });
        fallbackMemberProfiles.delete(uid);
      } catch (error) {
        if (!isMissingCol(error)) throw error;
        const prev = fallbackMemberProfiles.get(uid) || {};
        fallbackMemberProfiles.set(uid, {
          ...prev,
          documentNumber: documentNumber ?? null,
          phone: phone ?? null,
          goalTarget: Number(goalTarget || 0),
        });
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: baseBody,
        });
      }
      return getMemberById(uid);
    },

    async setUserBlocked(id, blocked, actor = null) {
      const uid = Number(id);
      const isBlocked = Boolean(blocked);
      const byName = isBlocked ? (actor?.name || null) : null;
      const byRole = isBlocked ? (actor?.role || null) : null;
      const byUsername = isBlocked ? (actor?.username || null) : null;
      if (isBlocked) fallbackUserSuspensions.set(uid, { name: byName, role: byRole, username: byUsername });
      else fallbackUserSuspensions.delete(uid);
      try {
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: {
            blocked: isBlocked,
            blocked_by_name: byName,
            blocked_by_role: byRole,
            blocked_by_username: byUsername,
          },
        });
      } catch (error) {
        if (!(error.code === '42703' || error.code === 'PGRST204' || /blocked_by_/i.test(error.message || ''))) throw error;
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { blocked: isBlocked },
        });
      }
      if (isBlocked) await this.deleteUserSessions(id);
      return getMemberById(id);
    },

    async resetUserPassword(id, passwordHash) {
      await request(`/users?id=eq.${Number(id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { password_hash: passwordHash, must_change_password: true },
      });
      await this.deleteUserSessions(id);
      return getMemberById(id);
    },

    async deleteTeamMember(id) {
      const uid = Number(id);
      fallbackCoordinatorMunis.delete(uid);
      await this.deleteUserSessions(uid);
      await request(`/leader_localities?leader_id=eq.${uid}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      });
      try {
        await request(`/coordinator_municipalities?coordinator_id=eq.${uid}`, {
          method: 'DELETE',
          prefer: 'return=minimal',
        });
      } catch { /* ignore if unmigrated */ }
      await request(`/users?coordinator_id=eq.${uid}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { coordinator_id: null },
      });
      await request(`/users?id=eq.${uid}`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      });
      return true;
    },

    async setCoordinatorMunicipalities(coordId, municipalityIds) {
      const cid = Number(coordId);
      const uniqueIds = [...new Set((municipalityIds || []).map(Number).filter(Boolean))];
      const primaryId = uniqueIds[0] || null;
      fallbackCoordinatorMunis.set(cid, uniqueIds);
      await request(`/users?id=eq.${cid}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { municipality_id: primaryId },
      });
      try {
        await request(`/coordinator_municipalities?coordinator_id=eq.${cid}`, {
          method: 'DELETE',
          prefer: 'return=minimal',
        });
        if (uniqueIds.length) {
          await request('/coordinator_municipalities', {
            method: 'POST',
            prefer: 'resolution=ignore-duplicates,return=minimal',
            body: uniqueIds.map((mid) => ({ coordinator_id: cid, municipality_id: mid })),
          });
        }
      } catch { /* fallback map covers unmigrated schemas */ }
      return getMemberById(cid);
    },

    async setCoordinatorMunicipality(coordId, municipalityId) {
      return this.setCoordinatorMunicipalities(coordId, municipalityId ? [municipalityId] : []);
    },

    async getCoordinatorMunicipalities(coordId) {
      const member = await getMemberById(coordId);
      return member?.assignedMunicipalities || [];
    },

    async getLeaderLocalities(leaderId) {
      return getLeaderLocalities(leaderId);
    },

    async replaceLeaderLocalities(leaderId, localityIds) {
      await request('/rpc/replace_leader_localities', {
        method: 'POST',
        body: { p_leader_id: Number(leaderId), p_locality_ids: localityIds.map(Number) },
      });
      return getLeaderLocalities(leaderId);
    },

    async getSupervisorSummary(coordinatorId) {
      const coord = await getMemberById(coordinatorId);
      if (!coord) return null;
      return {
        id: Number(coord.id),
        displayName: coord.displayName,
        username: coord.username,
        municipalityId: coord.municipalityId,
        municipalityName: coord.municipalityName,
        municipalityIds: coord.municipalityIds || [],
        assignedMunicipalities: coord.assignedMunicipalities || [],
      };
    },

    async getApiConfigRaw() {
      return selectOne('/api_config?id=eq.1&select=*&limit=1');
    },

    async saveApiConfig({ baseUrl, httpMethod, docParam, authType, authHeader, authToken, clearToken, timeoutMs }) {
      const existing = await this.getApiConfigRaw();
      const nextToken = authType === 'none'
        ? null
        : clearToken
          ? null
          : (authToken ? authToken : (existing?.auth_token || null));
      const { data } = await request('/api_config?on_conflict=id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: {
          id: 1,
          base_url: baseUrl,
          http_method: httpMethod,
          doc_param: docParam,
          auth_type: authType,
          auth_header: authHeader || null,
          auth_token: nextToken,
          timeout_ms: timeoutMs,
          updated_at: new Date().toISOString(),
        },
      });
      return Array.isArray(data) ? data[0] : data;
    },

    async saveApiTestResult({ status, httpCode, message, responsePreview }) {
      const { data } = await request('/api_config?id=eq.1', {
        method: 'PATCH',
        prefer: 'return=representation',
        body: {
          last_test_status: status,
          last_test_at: new Date().toISOString(),
          last_test_http_code: httpCode,
          last_test_message: message,
          last_test_response: responsePreview,
        },
      });
      return Array.isArray(data) ? data[0] : data;
    },

    async recordApiUsage(userId, success = true) {
      await request('/api_usage_logs', {
        method: 'POST',
        prefer: 'return=minimal',
        body: { user_id: Number(userId), success: Boolean(success) },
      });
    },

    async getApiUsageSummary() {
      const [logs, users] = await Promise.all([
        selectAll('/api_usage_logs?select=user_id'),
        selectAll('/users?select=id,username'),
      ]);
      const usernameById = new Map(users.map((u) => [Number(u.id), u.username]));
      const counts = new Map();
      for (const row of logs) {
        const username = usernameById.get(Number(row.user_id));
        if (!username) continue;
        counts.set(username, (counts.get(username) || 0) + 1);
      }
      const byUser = [...counts.entries()]
        .map(([username, queryCount]) => ({ username, queryCount }))
        .sort((a, b) => (b.queryCount - a.queryCount) || a.username.localeCompare(b.username, 'es-CO', { sensitivity: 'base' }));
      return {
        totalQueries: logs.length,
        byUser,
      };
    },

    async listSupporters(campaignId = null) {
      const hydrate = async (rows) => {
        if (!rows.length) return [];
        const [munis, locs, users] = await Promise.all([
          selectAll('/municipalities?select=id,name'),
          selectAll('/localities?select=id,name,kind'),
          selectAll('/users?select=id,display_name,coordinator_id'),
        ]);
        const muniMap = new Map(munis.map((m) => [Number(m.id), m.name]));
        const locMap = new Map(locs.map((l) => [Number(l.id), l]));
        const userMap = new Map(users.map((u) => [Number(u.id), u]));
        return rows
          .filter((r) => !campaignId || Number(r.campaign_id) === Number(campaignId))
          .sort((a, b) => Number(b.id) - Number(a.id))
          .map((r) => {
            const loc = r.locality_id ? locMap.get(Number(r.locality_id)) : null;
            const leader = r.assigned_leader_id ? userMap.get(Number(r.assigned_leader_id)) : null;
            const sweepFb = fallbackSweepState.get(Number(r.id));
            const effectiveVoted = r.voted !== undefined ? Boolean(r.voted) : Boolean(sweepFb?.voted);
            return {
              id: Number(r.id),
              campaignId: Number(r.campaign_id),
              documentNumber: r.document_number,
              fullName: r.full_name,
              phone: r.phone || null,
              municipalityId: r.municipality_id ? Number(r.municipality_id) : null,
              municipalityName: r.municipality_id ? (muniMap.get(Number(r.municipality_id)) || null) : null,
              localityId: r.locality_id ? Number(r.locality_id) : null,
              localityName: loc?.name || null,
              localityKind: loc?.kind || null,
              pollingPlace: r.polling_place || null,
              pollingTable: r.polling_table || null,
              status: r.status,
              acceptedSupport: Boolean(r.accepted_support),
              acceptedByUserId: r.accepted_by_user_id ? Number(r.accepted_by_user_id) : null,
              acceptedByName: r.accepted_by_name,
              acceptedAt: r.accepted_at,
              registeredByUserId: r.registered_by_user_id ? Number(r.registered_by_user_id) : null,
              registeredByName: r.registered_by_name,
              assignedLeaderId: r.assigned_leader_id ? Number(r.assigned_leader_id) : null,
              assignedLeaderName: leader?.display_name || null,
              assignedCoordinatorId: leader?.coordinator_id ? Number(leader.coordinator_id) : null,
              apiLookupStatus: r.api_lookup_status || 'none',
              apiResultConfirmed: Boolean(r.api_result_confirmed),
              retiredByName: r.retired_by_name || null,
              retiredAt: r.retired_at || null,
              voted: effectiveVoted,
              votedByUserId: r.voted_by_user_id ? Number(r.voted_by_user_id) : (sweepFb?.votedByUserId || null),
              votedByName: r.voted_by_name || sweepFb?.votedByName || null,
              votedAt: r.voted_at || sweepFb?.votedAt || null,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
            };
          });
      };

      try {
        const filter = campaignId ? `/supporters?campaign_id=eq.${Number(campaignId)}&select=*&order=id.desc` : '/supporters?select=*&order=id.desc';
        const rows = await selectAll(filter);
        return hydrate(rows);
      } catch (error) {
        if (!isMissingSupportersTable(error)) throw error;
        return hydrate([...fallbackSupporters.values()]);
      }
    },

    async findSupporterById(id) {
      const sid = Number(id);
      let row = null;
      try {
        row = await selectOne(`/supporters?id=eq.${sid}&select=*&limit=1`);
      } catch (error) {
        if (!isMissingSupportersTable(error)) throw error;
        row = fallbackSupporters.get(sid) || null;
      }
      if (!row) return null;
      const [muni, loc, leader] = await Promise.all([
        row.municipality_id ? selectOne(`/municipalities?id=eq.${Number(row.municipality_id)}&select=id,name&limit=1`) : Promise.resolve(null),
        row.locality_id ? selectOne(`/localities?id=eq.${Number(row.locality_id)}&select=id,name,kind&limit=1`) : Promise.resolve(null),
        row.assigned_leader_id ? selectOne(`/users?id=eq.${Number(row.assigned_leader_id)}&select=id,display_name,coordinator_id&limit=1`) : Promise.resolve(null),
      ]);
      const sweepFb = fallbackSweepState.get(sid);
      const effectiveVoted = row.voted !== undefined ? Boolean(row.voted) : Boolean(sweepFb?.voted);
      return {
        id: sid,
        campaignId: Number(row.campaign_id),
        documentNumber: row.document_number,
        fullName: row.full_name,
        phone: row.phone || null,
        municipalityId: row.municipality_id ? Number(row.municipality_id) : null,
        municipalityName: muni?.name || null,
        localityId: row.locality_id ? Number(row.locality_id) : null,
        localityName: loc?.name || null,
        localityKind: loc?.kind || null,
        pollingPlace: row.polling_place || null,
        pollingTable: row.polling_table || null,
        status: row.status,
        acceptedSupport: Boolean(row.accepted_support),
        acceptedByUserId: row.accepted_by_user_id ? Number(row.accepted_by_user_id) : null,
        acceptedByName: row.accepted_by_name,
        acceptedAt: row.accepted_at,
        registeredByUserId: row.registered_by_user_id ? Number(row.registered_by_user_id) : null,
        registeredByName: row.registered_by_name,
        assignedLeaderId: row.assigned_leader_id ? Number(row.assigned_leader_id) : null,
        assignedLeaderName: leader?.display_name || null,
        assignedCoordinatorId: leader?.coordinator_id ? Number(leader.coordinator_id) : null,
        apiLookupStatus: row.api_lookup_status || 'none',
        apiResultConfirmed: Boolean(row.api_result_confirmed),
        retiredByName: row.retired_by_name || null,
        retiredAt: row.retired_at || null,
        voted: effectiveVoted,
        votedByUserId: row.voted_by_user_id ? Number(row.voted_by_user_id) : (sweepFb?.votedByUserId || null),
        votedByName: row.voted_by_name || sweepFb?.votedByName || null,
        votedAt: row.voted_at || sweepFb?.votedAt || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },

    async findSupporterByDocument(campaignId, documentNumber) {
      const all = await this.listSupporters(campaignId);
      const target = String(documentNumber || '').toLowerCase();
      return all.find((s) => String(s.documentNumber || '').toLowerCase() === target) || null;
    },

    async createSupporter(payload) {
      const now = new Date().toISOString();
      const rowBody = {
        campaign_id: Number(payload.campaignId),
        document_number: payload.documentNumber,
        full_name: payload.fullName,
        phone: payload.phone ?? null,
        municipality_id: payload.municipalityId ?? null,
        locality_id: payload.localityId ?? null,
        polling_place: payload.pollingPlace ?? null,
        polling_table: payload.pollingTable ?? null,
        status: payload.status,
        accepted_support: true,
        accepted_by_user_id: payload.acceptedByUserId ?? null,
        accepted_by_name: payload.acceptedByName,
        accepted_at: now,
        registered_by_user_id: payload.registeredByUserId ?? null,
        registered_by_name: payload.registeredByName,
        assigned_leader_id: payload.assignedLeaderId ?? null,
        api_lookup_status: payload.apiLookupStatus || 'none',
        api_result_confirmed: Boolean(payload.apiResultConfirmed),
        created_at: now,
        updated_at: now,
      };
      try {
        const { data } = await request('/supporters', {
          method: 'POST',
          prefer: 'return=representation',
          body: rowBody,
        });
        const created = Array.isArray(data) ? data[0] : data;
        return this.findSupporterById(Number(created.id));
      } catch (error) {
        if (!isMissingSupportersTable(error)) throw error;
        const dup = [...fallbackSupporters.values()].some((r) => Number(r.campaign_id) === Number(payload.campaignId) && String(r.document_number).toLowerCase() === String(payload.documentNumber).toLowerCase());
        if (dup) throw dupError();
        const id = fallbackSupporterSeq++;
        fallbackSupporters.set(id, { id, ...rowBody, retired_by_name: null, retired_at: null });
        return this.findSupporterById(id);
      }
    },

    async updateSupporter(id, patch) {
      const sid = Number(id);
      const now = new Date().toISOString();
      const body = {
        document_number: patch.documentNumber,
        full_name: patch.fullName,
        phone: patch.phone ?? null,
        municipality_id: patch.municipalityId ?? null,
        locality_id: patch.localityId ?? null,
        polling_place: patch.pollingPlace ?? null,
        polling_table: patch.pollingTable ?? null,
        status: patch.status,
        api_lookup_status: patch.apiLookupStatus || 'none',
        api_result_confirmed: Boolean(patch.apiResultConfirmed),
        assigned_leader_id: patch.assignedLeaderId ?? null,
        updated_at: now,
      };
      try {
        await request(`/supporters?id=eq.${sid}`, { method: 'PATCH', prefer: 'return=minimal', body });
        return this.findSupporterById(sid);
      } catch (error) {
        if (!isMissingSupportersTable(error)) throw error;
        const existing = fallbackSupporters.get(sid);
        if (!existing) return null;
        const dup = [...fallbackSupporters.values()].some((r) => r.id !== sid && Number(r.campaign_id) === Number(existing.campaign_id) && String(r.document_number).toLowerCase() === String(patch.documentNumber).toLowerCase());
        if (dup) throw dupError();
        fallbackSupporters.set(sid, { ...existing, ...body });
        return this.findSupporterById(sid);
      }
    },

    async setSupporterStatus(id, status, actor = null) {
      const sid = Number(id);
      const now = new Date().toISOString();
      const body = {
        status,
        retired_by_name: status === 'retired' ? (actor?.name || null) : null,
        retired_at: status === 'retired' ? now : null,
        updated_at: now,
      };
      try {
        await request(`/supporters?id=eq.${sid}`, { method: 'PATCH', prefer: 'return=minimal', body });
        return this.findSupporterById(sid);
      } catch (error) {
        if (!isMissingSupportersTable(error)) throw error;
        const existing = fallbackSupporters.get(sid);
        if (!existing) return null;
        fallbackSupporters.set(sid, { ...existing, ...body });
        return this.findSupporterById(sid);
      }
    },

    async setSupporterVoted(id, voted, actor = null) {
      const sid = Number(id);
      const now = new Date().toISOString();
      const isVoted = Boolean(voted);
      const sweepBody = {
        voted: isVoted,
        voted_by_user_id: isVoted && actor?.userId ? Number(actor.userId) : null,
        voted_by_name: isVoted ? (actor?.name || null) : null,
        voted_at: isVoted ? now : null,
        updated_at: now,
      };
      try {
        await request(`/supporters?id=eq.${sid}`, { method: 'PATCH', prefer: 'return=minimal', body: sweepBody });
        fallbackSweepState.delete(sid);
        return this.findSupporterById(sid);
      } catch (error) {
        if (isMissingSweepCols(error)) {
          fallbackSweepState.set(sid, {
            voted: isVoted,
            votedByUserId: sweepBody.voted_by_user_id,
            votedByName: sweepBody.voted_by_name,
            votedAt: sweepBody.voted_at,
          });
          return this.findSupporterById(sid);
        }
        if (!isMissingSupportersTable(error)) throw error;
        const existing = fallbackSupporters.get(sid);
        if (!existing) return null;
        fallbackSupporters.set(sid, { ...existing, ...sweepBody });
        return this.findSupporterById(sid);
      }
    },

    async recordAuditEvent({ campaignId = null, actorUserId = null, actorName, actorRole, action, entityType, entityId = null, summary, details = null }) {
      const now = new Date().toISOString();
      const body = {
        campaign_id: campaignId ? Number(campaignId) : null,
        actor_user_id: actorUserId ? Number(actorUserId) : null,
        actor_name: String(actorName || 'Sistema'),
        actor_role: String(actorRole || 'system'),
        action: String(action),
        entity_type: String(entityType),
        entity_id: entityId ? Number(entityId) : null,
        summary: String(summary),
        details: details ? String(details) : null,
        created_at: now,
      };
      try {
        const { data } = await request('/audit_logs', { method: 'POST', prefer: 'return=representation', body });
        const row = Array.isArray(data) ? data[0] : data;
        return {
          id: Number(row.id),
          campaignId: row.campaign_id ? Number(row.campaign_id) : null,
          actorUserId: row.actor_user_id ? Number(row.actor_user_id) : null,
          actorName: row.actor_name,
          actorRole: row.actor_role,
          action: row.action,
          entityType: row.entity_type,
          entityId: row.entity_id ? Number(row.entity_id) : null,
          summary: row.summary,
          details: row.details || null,
          createdAt: row.created_at,
        };
      } catch (error) {
        if (!isMissingAuditTable(error)) throw error;
        const entry = {
          id: fallbackAuditSeq++,
          campaignId: body.campaign_id,
          actorUserId: body.actor_user_id,
          actorName: body.actor_name,
          actorRole: body.actor_role,
          action: body.action,
          entityType: body.entity_type,
          entityId: body.entity_id,
          summary: body.summary,
          details: body.details,
          createdAt: now,
        };
        fallbackAuditLogs.unshift(entry);
        if (fallbackAuditLogs.length > 500) fallbackAuditLogs.length = 500;
        return entry;
      }
    },

    async listAuditLogs(campaignId = null, { limit = 150 } = {}) {
      const maxRows = Math.max(1, Math.min(500, Number(limit || 150)));
      const filter = campaignId ? `&campaign_id=eq.${Number(campaignId)}` : '';
      try {
        const rows = await selectAll(`/audit_logs?select=*${filter}&order=id.desc&limit=${maxRows}`);
        return rows.map((r) => ({
          id: Number(r.id),
          campaignId: r.campaign_id ? Number(r.campaign_id) : null,
          actorUserId: r.actor_user_id ? Number(r.actor_user_id) : null,
          actorName: r.actor_name,
          actorRole: r.actor_role,
          action: r.action,
          entityType: r.entity_type,
          entityId: r.entity_id ? Number(r.entity_id) : null,
          summary: r.summary,
          details: r.details || null,
          createdAt: r.created_at,
        }));
      } catch (error) {
        if (!isMissingAuditTable(error)) throw error;
        return fallbackAuditLogs
          .filter((r) => !campaignId || r.campaignId === Number(campaignId) || r.campaignId === null)
          .slice(0, maxRows);
      }
    },

    async listPollingStations(campaignId = null) {
      const hydrate = async (rows) => {
        const munis = await selectAll('/municipalities?select=id,name');
        const muniMap = new Map(munis.map((m) => [Number(m.id), m.name]));
        return rows
          .filter((r) => !campaignId || Number(r.campaign_id) === Number(campaignId))
          .map((r) => ({
            id: Number(r.id),
            campaignId: Number(r.campaign_id),
            municipalityId: Number(r.municipality_id),
            municipalityName: muniMap.get(Number(r.municipality_id)) || '',
            name: r.name,
            tablesCount: Number(r.tables_count || 1),
            createdAt: r.created_at,
          }))
          .sort((a, b) => (a.municipalityName.localeCompare(b.municipalityName, 'es-CO')) || a.name.localeCompare(b.name, 'es-CO'));
      };
      try {
        const filter = campaignId ? `/polling_stations?campaign_id=eq.${Number(campaignId)}&select=*` : '/polling_stations?select=*';
        return hydrate(await selectAll(filter));
      } catch (error) {
        if (!isMissingStationsTable(error)) throw error;
        return hydrate([...fallbackStations.values()]);
      }
    },

    async findPollingStationById(id) {
      const all = await this.listPollingStations(null);
      return all.find((s) => s.id === Number(id)) || null;
    },

    async createPollingStation({ campaignId, municipalityId, name, tablesCount }) {
      const now = new Date().toISOString();
      const body = { campaign_id: Number(campaignId), municipality_id: Number(municipalityId), name: String(name), tables_count: Number(tablesCount || 1), created_at: now };
      try {
        const { data } = await request('/polling_stations', { method: 'POST', prefer: 'return=representation', body });
        const row = Array.isArray(data) ? data[0] : data;
        return this.findPollingStationById(Number(row.id));
      } catch (error) {
        if (!isMissingStationsTable(error)) throw error;
        const dup = [...fallbackStations.values()].some((r) => Number(r.campaign_id) === Number(campaignId) && Number(r.municipality_id) === Number(municipalityId) && String(r.name).toLowerCase() === String(name).toLowerCase());
        if (dup) throw dupError();
        const id = fallbackStationSeq++;
        fallbackStations.set(id, { id, ...body });
        return this.findPollingStationById(id);
      }
    },

    async deletePollingStation(id) {
      const sid = Number(id);
      try {
        const { data } = await request(`/polling_stations?id=eq.${sid}`, { method: 'DELETE', prefer: 'return=representation' });
        return Array.isArray(data) ? data.length > 0 : Boolean(data);
      } catch (error) {
        if (!isMissingStationsTable(error)) throw error;
        return fallbackStations.delete(sid);
      }
    },

    async listWitnessAssignments(campaignId = null) {
      const hydrate = async (rows) => {
        const [munis, users] = await Promise.all([
          selectAll('/municipalities?select=id,name'),
          selectAll('/users?role=eq.witness&select=id,display_name,username'),
        ]);
        const muniMap = new Map(munis.map((m) => [Number(m.id), m.name]));
        const userMap = new Map(users.map((u) => [Number(u.id), u]));
        return rows
          .filter((r) => !campaignId || Number(r.campaign_id) === Number(campaignId))
          .map((r) => {
            const wu = userMap.get(Number(r.witness_user_id));
            return {
              id: Number(r.id),
              campaignId: Number(r.campaign_id),
              witnessUserId: Number(r.witness_user_id),
              witnessName: wu?.display_name || '',
              witnessUsername: wu?.username || '',
              stationId: r.station_id ? Number(r.station_id) : null,
              municipalityId: r.municipality_id ? Number(r.municipality_id) : null,
              municipalityName: r.municipality_id ? (muniMap.get(Number(r.municipality_id)) || null) : null,
              pollingPlace: r.polling_place,
              pollingTable: r.polling_table,
              attendanceStatus: r.attendance_status || 'pending',
              attendanceUpdatedByName: r.attendance_updated_by_name || null,
              attendanceUpdatedAt: r.attendance_updated_at || null,
              active: Boolean(r.active),
              assignedAt: r.assigned_at,
            };
          });
      };
      try {
        const filter = campaignId ? `/witness_assignments?campaign_id=eq.${Number(campaignId)}&select=*` : '/witness_assignments?select=*';
        return hydrate(await selectAll(filter));
      } catch (error) {
        if (!isMissingWitnessTable(error)) throw error;
        return hydrate([...fallbackWitnessAssignments.values()]);
      }
    },

    async getWitnessAssignment(witnessUserId) {
      const all = await this.listWitnessAssignments(null);
      return all.find((w) => w.witnessUserId === Number(witnessUserId)) || null;
    },

    async assignWitnessToTable({ campaignId, witnessUserId, stationId, municipalityId, pollingPlace, pollingTable }) {
      const now = new Date().toISOString();
      const body = {
        campaign_id: Number(campaignId),
        witness_user_id: Number(witnessUserId),
        station_id: stationId ? Number(stationId) : null,
        municipality_id: municipalityId ? Number(municipalityId) : null,
        polling_place: pollingPlace,
        polling_table: pollingTable,
        attendance_status: 'pending',
        attendance_updated_by_name: null,
        attendance_updated_at: null,
        active: true,
        assigned_at: now,
      };
      try {
        await request('/witness_assignments?on_conflict=campaign_id,witness_user_id', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=minimal',
          body,
        });
        return this.getWitnessAssignment(witnessUserId);
      } catch (error) {
        if (!isMissingWitnessTable(error)) throw error;
        const existing = [...fallbackWitnessAssignments.values()].find((r) => Number(r.campaign_id) === Number(campaignId) && Number(r.witness_user_id) === Number(witnessUserId));
        const id = existing ? existing.id : fallbackWitnessSeq++;
        fallbackWitnessAssignments.set(id, { id, ...body });
        return this.getWitnessAssignment(witnessUserId);
      }
    },

    async updateWitnessAttendance(witnessUserId, attendanceStatus, actor = null) {
      const wid = Number(witnessUserId);
      const now = new Date().toISOString();
      const body = {
        attendance_status: attendanceStatus,
        attendance_updated_by_name: actor?.name || null,
        attendance_updated_at: now,
        active: attendanceStatus !== 'absent',
      };
      try {
        await request(`/witness_assignments?witness_user_id=eq.${wid}`, { method: 'PATCH', prefer: 'return=minimal', body });
        return this.getWitnessAssignment(wid);
      } catch (error) {
        if (!isMissingWitnessTable(error)) throw error;
        const existing = [...fallbackWitnessAssignments.values()].find((r) => Number(r.witness_user_id) === wid);
        if (!existing) return null;
        fallbackWitnessAssignments.set(existing.id, { ...existing, ...body });
        return this.getWitnessAssignment(wid);
      }
    },

    async close() {},
  };
}
