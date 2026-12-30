import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROLE_ORDER, dupError, createSupabaseRestStore } from './supabase-store.mjs';
export { createSupabaseRestStore };

function initSqliteDatabase(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -65536;
    PRAGMA busy_timeout = 5000;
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
      campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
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
  ensureColumn('users', 'mfa_secret_enc', 'TEXT');
  ensureColumn('users', 'mfa_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'mfa_recovery_hashes', 'TEXT');
  ensureColumn('users', 'mfa_last_step', 'INTEGER');
  ensureColumn('sessions', 'last_seen_at', 'INTEGER');
  ensureColumn('sessions', 'reauth_at', 'INTEGER');
  ensureColumn('sessions', 'ua_hash', 'TEXT');
  ensureColumn('sessions', 'ip_prefix', 'TEXT');
  ensureColumn('sessions', 'mfa_verified', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('campaigns', 'suspended_by_name', 'TEXT');
  ensureColumn('campaigns', 'suspended_by_role', 'TEXT');
  ensureColumn('supporters', 'voted', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('supporters', 'voted_by_user_id', 'INTEGER');
  ensureColumn('supporters', 'voted_by_name', 'TEXT');
  ensureColumn('supporters', 'voted_at', 'TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS users_campaign_role_idx ON users(campaign_id, role);
    CREATE INDEX IF NOT EXISTS users_coordinator_idx ON users(coordinator_id);
    CREATE INDEX IF NOT EXISTS supporters_campaign_id_idx ON supporters(campaign_id, id DESC);
    CREATE INDEX IF NOT EXISTS supporters_campaign_doc_idx ON supporters(campaign_id, document_number COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS supporters_leader_idx ON supporters(assigned_leader_id);
    CREATE INDEX IF NOT EXISTS supporters_registered_by_idx ON supporters(registered_by_user_id);
    CREATE INDEX IF NOT EXISTS audit_logs_campaign_idx ON audit_logs(campaign_id, id DESC);
    CREATE INDEX IF NOT EXISTS polling_stations_campaign_idx ON polling_stations(campaign_id);
    CREATE INDEX IF NOT EXISTS witness_assignments_campaign_idx ON witness_assignments(campaign_id);
    CREATE INDEX IF NOT EXISTS witness_assignments_user_idx ON witness_assignments(witness_user_id);
    CREATE INDEX IF NOT EXISTS localities_muni_idx ON localities(municipality_id);
    CREATE INDEX IF NOT EXISTS leader_localities_locality_idx ON leader_localities(locality_id);
    CREATE INDEX IF NOT EXISTS coordinator_municipalities_muni_idx ON coordinator_municipalities(municipality_id);
    CREATE INDEX IF NOT EXISTS supporters_campaign_leader_idx ON supporters(campaign_id, assigned_leader_id);
    CREATE INDEX IF NOT EXISTS supporters_witness_scope_idx ON supporters(campaign_id, status, municipality_id);
    CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);
    CREATE TRIGGER IF NOT EXISTS audit_logs_no_update
    BEFORE UPDATE ON audit_logs
    WHEN NOT (
      (
        OLD.actor_user_id IS NOT NULL
        AND NEW.actor_user_id IS NULL
        AND NEW.campaign_id IS OLD.campaign_id
        AND NEW.id IS OLD.id
        AND NEW.actor_name IS OLD.actor_name
        AND NEW.actor_role IS OLD.actor_role
        AND NEW.action IS OLD.action
        AND NEW.entity_type IS OLD.entity_type
        AND NEW.entity_id IS OLD.entity_id
        AND NEW.summary IS OLD.summary
        AND NEW.details IS OLD.details
        AND NEW.created_at IS OLD.created_at
      )
      OR (
        OLD.campaign_id IS NOT NULL
        AND NEW.campaign_id IS NULL
        AND NEW.actor_user_id IS OLD.actor_user_id
        AND NEW.id IS OLD.id
        AND NEW.actor_name IS OLD.actor_name
        AND NEW.actor_role IS OLD.actor_role
        AND NEW.action IS OLD.action
        AND NEW.entity_type IS OLD.entity_type
        AND NEW.entity_id IS OLD.entity_id
        AND NEW.summary IS OLD.summary
        AND NEW.details IS OLD.details
        AND NEW.created_at IS OLD.created_at
      )
    )
    BEGIN
      SELECT RAISE(ABORT, 'audit_logs is append-only: UPDATE is forbidden');
    END;
    CREATE TRIGGER IF NOT EXISTS audit_logs_no_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'audit_logs is append-only: DELETE is forbidden');
    END;
  `);

  const existingCampaign = db.prepare('SELECT scope_type, municipality FROM campaigns ORDER BY id ASC LIMIT 1').get();
  if (existingCampaign?.scope_type === 'municipality' && existingCampaign.municipality) {
    db.prepare('INSERT OR IGNORE INTO municipalities (name) VALUES (?)').run(existingCampaign.municipality);
  }
}

export function createSqliteStore(dbPath) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  initSqliteDatabase(db);
  const stmtCache = new Map();
  const stmt = (sql) => {
    let s = stmtCache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      stmtCache.set(sql, s);
    }
    return s;
  };
  const chunkArray = (arr, size = 400) => {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  };

  const getLeaderLocalities = (leaderId) => stmt(`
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

  const formatMembersBulk = (rows) => {
    if (!rows.length) return [];
    const coordIds = [...new Set(rows.filter((r) => r.role === 'coordinator').map((r) => Number(r.id)))];
    const leaderIds = [...new Set(rows.filter((r) => r.role === 'leader').map((r) => Number(r.id)))];
    const coordMunisMap = new Map();
    for (const chunk of chunkArray(coordIds, 400)) {
      const ph = chunk.map(() => '?').join(',');
      const coordRows = db.prepare(`
        SELECT cm.coordinator_id, m.id, m.name
        FROM coordinator_municipalities cm
        JOIN municipalities m ON m.id = cm.municipality_id
        WHERE cm.coordinator_id IN (${ph})
        ORDER BY m.name COLLATE NOCASE
      `).all(...chunk);
      for (const r of coordRows) {
        const cid = Number(r.coordinator_id);
        if (!coordMunisMap.has(cid)) coordMunisMap.set(cid, []);
        coordMunisMap.get(cid).push({ id: Number(r.id), name: r.name });
      }
    }
    const leaderLocsMap = new Map();
    for (const chunk of chunkArray(leaderIds, 400)) {
      const ph = chunk.map(() => '?').join(',');
      const leaderLocRows = db.prepare(`
        SELECT ll.leader_id, l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind
        FROM leader_localities ll
        JOIN localities l ON l.id = ll.locality_id
        JOIN municipalities m ON m.id = l.municipality_id
        WHERE ll.leader_id IN (${ph})
        ORDER BY l.name COLLATE NOCASE
      `).all(...chunk);
      for (const r of leaderLocRows) {
        const lid = Number(r.leader_id);
        if (!leaderLocsMap.has(lid)) leaderLocsMap.set(lid, []);
        leaderLocsMap.get(lid).push({
          id: r.id,
          municipalityId: r.municipalityId,
          municipalityName: r.municipalityName,
          name: r.name,
          kind: r.kind,
        });
      }
    }
    return rows.map((row) => {
      let assignedMunicipalities = [];
      if (row.role === 'coordinator') {
        const fromJoin = coordMunisMap.get(Number(row.id));
        if (fromJoin?.length) {
          assignedMunicipalities = fromJoin;
        } else if (row.municipality_id && row.municipality_name) {
          assignedMunicipalities = [{ id: Number(row.municipality_id), name: row.municipality_name }];
        }
      }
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
        localities: row.role === 'leader' ? (leaderLocsMap.get(Number(row.id)) || []) : [],
      };
    });
  };

  const SUPPORTER_SELECT_SQL = `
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
  `;

  const mapSupporterRow = (r) => ({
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
      return stmt('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) || null;
    },

    async findUserById(id) {
      return stmt('SELECT * FROM users WHERE id = ?').get(id) || null;
    },

    async getAccountState(role, campaignId = null) {
      return getAccountState(role, campaignId);
    },

    async createSession({ tokenHash, userId, csrfToken, expiresAt, lastSeenAt = Date.now(), reauthAt = Date.now(), uaHash = null, ipPrefix = null, mfaVerified = false }) {
      stmt('INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, last_seen_at, reauth_at, ua_hash, ip_prefix, mfa_verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(tokenHash, userId, csrfToken, expiresAt, lastSeenAt, reauthAt, uaHash, ipPrefix, mfaVerified ? 1 : 0);
    },

    async getSessionRow(tokenHash) {
      return stmt(`SELECT s.csrf_token, s.expires_at, s.last_seen_at, s.reauth_at, s.ua_hash, s.ip_prefix, s.mfa_verified, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(tokenHash) || null;
    },

    async touchSession(tokenHash, { lastSeenAt = null, reauthAt = null } = {}) {
      if (lastSeenAt !== null && reauthAt !== null) {
        stmt('UPDATE sessions SET last_seen_at = ?, reauth_at = ? WHERE token_hash = ?').run(lastSeenAt, reauthAt, tokenHash);
      } else if (lastSeenAt !== null) {
        stmt('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(lastSeenAt, tokenHash);
      } else if (reauthAt !== null) {
        stmt('UPDATE sessions SET reauth_at = ? WHERE token_hash = ?').run(reauthAt, tokenHash);
      }
    },

    async setUserMfaPending(userId, secretEnc) {
      db.prepare('UPDATE users SET mfa_secret_enc = ?, mfa_enabled = 0, mfa_recovery_hashes = NULL, mfa_last_step = NULL WHERE id = ?')
        .run(secretEnc, Number(userId));
    },

    async enableUserMfa(userId, { secretEnc, recoveryHashes, lastStep = null }) {
      db.prepare('UPDATE users SET mfa_secret_enc = ?, mfa_enabled = 1, mfa_recovery_hashes = ?, mfa_last_step = ? WHERE id = ?')
        .run(secretEnc, JSON.stringify(recoveryHashes || []), lastStep, Number(userId));
    },

    async disableUserMfa(userId) {
      db.prepare('UPDATE users SET mfa_secret_enc = NULL, mfa_enabled = 0, mfa_recovery_hashes = NULL, mfa_last_step = NULL WHERE id = ?')
        .run(Number(userId));
    },

    async updateUserMfaState(userId, { lastStep = undefined, recoveryHashes = undefined } = {}) {
      if (lastStep !== undefined && recoveryHashes !== undefined) {
        db.prepare('UPDATE users SET mfa_last_step = ?, mfa_recovery_hashes = ? WHERE id = ?')
          .run(lastStep, JSON.stringify(recoveryHashes), Number(userId));
      } else if (lastStep !== undefined) {
        db.prepare('UPDATE users SET mfa_last_step = ? WHERE id = ?').run(lastStep, Number(userId));
      } else if (recoveryHashes !== undefined) {
        db.prepare('UPDATE users SET mfa_recovery_hashes = ? WHERE id = ?')
          .run(JSON.stringify(recoveryHashes), Number(userId));
      }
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
      return stmt('SELECT id, name, candidate_name, candidate_document, candidate_phone, scope_type, department, municipality, status, suspended_by_name, suspended_by_role, created_at FROM campaigns WHERE id = ?').get(Number(id)) || null;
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
      const cid = Number(id);
      db.prepare('UPDATE audit_logs SET campaign_id = NULL WHERE campaign_id = ?').run(cid);
      db.prepare('DELETE FROM users WHERE campaign_id = ?').run(cid);
      const result = db.prepare('DELETE FROM campaigns WHERE id = ?').run(cid);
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
      return stmt('SELECT id, name FROM municipalities ORDER BY name COLLATE NOCASE').all();
    },

    async findMunicipalityById(id) {
      return stmt('SELECT id, name FROM municipalities WHERE id = ?').get(id) || null;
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
        ? stmt('SELECT l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind FROM localities l JOIN municipalities m ON m.id = l.municipality_id WHERE l.municipality_id = ? ORDER BY l.name COLLATE NOCASE').all(municipalityId)
        : stmt('SELECT l.id, l.municipality_id AS municipalityId, m.name AS municipalityName, l.name, l.kind FROM localities l JOIN municipalities m ON m.id = l.municipality_id ORDER BY m.name COLLATE NOCASE, l.name COLLATE NOCASE').all();
    },

    async findLocalityById(id) {
      return stmt('SELECT id, municipality_id FROM localities WHERE id = ?').get(id) || null;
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

    async listTeam(campaignId = null) {
      const rows = campaignId
        ? stmt(`
            SELECT u.*, m.name AS municipality_name, c.display_name AS coordinator_name
            FROM users u
            LEFT JOIN municipalities m ON m.id = u.municipality_id
            LEFT JOIN users c ON c.id = u.coordinator_id
            WHERE u.role IN ('coordinator', 'leader', 'witness') AND u.campaign_id = ?
            ORDER BY CASE u.role WHEN 'coordinator' THEN 1 WHEN 'leader' THEN 2 ELSE 3 END, u.display_name COLLATE NOCASE
          `).all(Number(campaignId))
        : stmt(`
            SELECT u.*, m.name AS municipality_name, c.display_name AS coordinator_name
            FROM users u
            LEFT JOIN municipalities m ON m.id = u.municipality_id
            LEFT JOIN users c ON c.id = u.coordinator_id
            WHERE u.role IN ('coordinator', 'leader', 'witness')
            ORDER BY CASE u.role WHEN 'coordinator' THEN 1 WHEN 'leader' THEN 2 ELSE 3 END, u.display_name COLLATE NOCASE
          `).all();
      return formatMembersBulk(rows);
    },

    async listCoordinatorLeaders(coordinatorId) {
      const rows = stmt(`
        SELECT u.*, m.name AS municipality_name, c.display_name AS coordinator_name
        FROM users u
        LEFT JOIN municipalities m ON m.id = u.municipality_id
        LEFT JOIN users c ON c.id = u.coordinator_id
        WHERE u.role = 'leader' AND u.coordinator_id = ?
        ORDER BY u.display_name COLLATE NOCASE
      `).all(coordinatorId);
      return formatMembersBulk(rows);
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
      const coord = stmt('SELECT id, display_name AS displayName, username FROM users WHERE id = ?').get(coordinatorId);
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

    async listSupporters(campaignId = null, filters = null) {
      const clauses = [];
      const params = [];
      if (campaignId) {
        clauses.push('s.campaign_id = ?');
        params.push(Number(campaignId));
      }
      if (filters && typeof filters === 'object') {
        if (filters.assignedLeaderId) {
          clauses.push('s.assigned_leader_id = ?');
          params.push(Number(filters.assignedLeaderId));
        }
        if (filters.registeredByUserId !== undefined) {
          const leaderIds = Array.isArray(filters.assignedLeaderIds)
            ? [...new Set(filters.assignedLeaderIds.map(Number).filter((n) => n > 0))]
            : [];
          if (leaderIds.length > 0 && leaderIds.length <= 400) {
            const ph = leaderIds.map(() => '?').join(',');
            clauses.push(`(s.registered_by_user_id = ? OR s.assigned_leader_id IN (${ph}))`);
            params.push(Number(filters.registeredByUserId), ...leaderIds);
          } else if (leaderIds.length === 0) {
            clauses.push('s.registered_by_user_id = ?');
            params.push(Number(filters.registeredByUserId));
          }
        }
        if (filters.status) {
          clauses.push('s.status = ?');
          params.push(String(filters.status));
        }
        if (filters.municipalityId) {
          clauses.push('s.municipality_id = ?');
          params.push(Number(filters.municipalityId));
        }
        if (filters.pollingPlace) {
          clauses.push('s.polling_place = ? COLLATE NOCASE');
          params.push(String(filters.pollingPlace));
        }
        if (filters.pollingTable) {
          clauses.push('s.polling_table = ? COLLATE NOCASE');
          params.push(String(filters.pollingTable));
        }
        if (filters.cursor && Number(filters.cursor) > 0) {
          clauses.push('s.id < ?');
          params.push(Number(filters.cursor));
        }
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      let limitSql = '';
      if (filters && typeof filters === 'object' && Number.isInteger(Number(filters.limit)) && Number(filters.limit) > 0) {
        limitSql = ' LIMIT ?';
        params.push(Number(filters.limit));
        if (Number.isInteger(Number(filters.offset)) && Number(filters.offset) > 0) {
          limitSql += ' OFFSET ?';
          params.push(Number(filters.offset));
        }
      }
      return stmt(`${SUPPORTER_SELECT_SQL} ${where} ORDER BY s.id DESC${limitSql}`).all(...params).map(mapSupporterRow);
    },

    async findSupporterById(id) {
      const row = stmt(`${SUPPORTER_SELECT_SQL} WHERE s.id = ? LIMIT 1`).get(Number(id));
      return row ? mapSupporterRow(row) : null;
    },

    async findSupporterByDocument(campaignId, documentNumber) {
      const row = stmt(`${SUPPORTER_SELECT_SQL} WHERE s.campaign_id = ? AND s.document_number = ? COLLATE NOCASE LIMIT 1`).get(Number(campaignId), String(documentNumber));
      return row ? mapSupporterRow(row) : null;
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
      const sql = campaignId
        ? `
          SELECT ps.*, m.name AS municipality_name
          FROM polling_stations ps
          JOIN municipalities m ON m.id = ps.municipality_id
          WHERE ps.campaign_id = ?
          ORDER BY m.name COLLATE NOCASE, ps.name COLLATE NOCASE
        `
        : `
          SELECT ps.*, m.name AS municipality_name
          FROM polling_stations ps
          JOIN municipalities m ON m.id = ps.municipality_id
          ORDER BY m.name COLLATE NOCASE, ps.name COLLATE NOCASE
        `;
      const rows = campaignId ? stmt(sql).all(Number(campaignId)) : stmt(sql).all();
      return rows.map((r) => ({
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
      const baseSelect = `
        SELECT wa.*, u.display_name AS witness_name, u.username AS witness_username, m.name AS municipality_name
        FROM witness_assignments wa
        JOIN users u ON u.id = wa.witness_user_id
        LEFT JOIN municipalities m ON m.id = wa.municipality_id
      `;
      const sql = campaignId
        ? `${baseSelect} WHERE wa.campaign_id = ? ORDER BY m.name COLLATE NOCASE, wa.polling_place COLLATE NOCASE, CAST(wa.polling_table AS INTEGER), wa.id ASC`
        : `${baseSelect} ORDER BY m.name COLLATE NOCASE, wa.polling_place COLLATE NOCASE, CAST(wa.polling_table AS INTEGER), wa.id ASC`;
      const rows = campaignId ? stmt(sql).all(Number(campaignId)) : stmt(sql).all();
      return rows.map((r) => ({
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
      const r = stmt(`
        SELECT wa.*, u.display_name AS witness_name, u.username AS witness_username, m.name AS municipality_name
        FROM witness_assignments wa
        JOIN users u ON u.id = wa.witness_user_id
        LEFT JOIN municipalities m ON m.id = wa.municipality_id
        WHERE wa.witness_user_id = ?
        LIMIT 1
      `).get(Number(witnessUserId));
      if (!r) return null;
      return {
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
      };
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
