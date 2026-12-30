export const ROLE_ORDER = {
  global_admin: 1,
  candidate: 2,
  chief: 3,
  coordinator: 4,
  leader: 5,
  witness: 6,
};

export const dupError = () => Object.assign(new Error('DUPLICATE'), { code: 'DUPLICATE' });

const escapeLike = (value) => String(value).replace(/[\\%_*,()"']/g, '\\$&');
const safeId = (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw Object.assign(new Error('INVALID_ID'), { status: 400 });
  }
  return n;
};
const byName = (a, b) => a.name.localeCompare(b.name, 'es-CO', { sensitivity: 'base' });
const byDisplayName = (a, b) => a.display_name.localeCompare(b.display_name, 'es-CO', { sensitivity: 'base' });

export function createSupabaseRestStore({ url, secretKey, fetchImpl = fetch }) {
  const restBase = `${url.replace(/\/$/, '')}/rest/v1`;

  async function request(path, { method = 'GET', body, prefer, headers = {} } = {}) {
    const signal = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
      ? AbortSignal.timeout(15_000)
      : undefined;
    const res = await fetchImpl(`${restBase}${path}`, {
      method,
      cache: 'no-store',
      ...(signal ? { signal } : {}),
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
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      if (res.status === 409 || data?.code === '23505') throw dupError();
      const err = new Error(data?.message || `Supabase error (${res.status})`);
      err.status = res.status;
      err.code = data?.code;
      err.upstream = true;
      err.expose = false;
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

  const chunkIds = (ids, size = 200) => {
    const out = [];
    for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
    return out;
  };

  async function selectByIds(table, col, ids, selectCols) {
    const unique = [...new Set(ids.map(Number).filter((n) => n > 0))];
    if (!unique.length) return [];
    const chunks = chunkIds(unique, 200);
    const groups = await Promise.all(
      chunks.map((c) => selectAll(`/${table}?${col}=in.(${c.join(',')})&select=${selectCols}`)),
    );
    return groups.flat();
  }

  async function assembleMembers(userRows) {
    if (!userRows.length) return [];
    const leaderIds = userRows.filter((u) => u.role === 'leader').map((u) => Number(u.id));
    const coordIds = userRows.filter((u) => u.role === 'coordinator').map((u) => Number(u.id));
    const [munis, locs, assignments, coordMuniRows] = await Promise.all([
      selectAll('/municipalities?select=id,name'),
      leaderIds.length ? selectAll('/localities?select=id,municipality_id,name,kind') : Promise.resolve([]),
      leaderIds.length
        ? (leaderIds.length <= 2000
            ? selectByIds('leader_localities', 'leader_id', leaderIds, 'leader_id,locality_id')
            : selectAll('/leader_localities?select=leader_id,locality_id'))
        : Promise.resolve([]),
      coordIds.length
        ? (coordIds.length <= 2000
            ? selectByIds('coordinator_municipalities', 'coordinator_id', coordIds, 'coordinator_id,municipality_id').catch(() => [])
            : selectAll('/coordinator_municipalities?select=coordinator_id,municipality_id').catch(() => []))
        : Promise.resolve([]),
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
    const row = await selectOne(`/users?id=eq.${safeId(id)}&select=*&limit=1`);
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
  const fallbackUserMfa = new Map();
  const fallbackSessionMeta = new Map();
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
  const isMissingMfaOrSessionCols = (err) => err?.code === '42703' || err?.code === 'PGRST204' || /mfa_|last_seen_at|reauth_at|ua_hash|ip_prefix/i.test(err?.message || '');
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
    const mfaFb = fallbackUserMfa.get(uid);
    const withMfa = mfaFb
      ? {
          ...withProfile,
          mfa_secret_enc: withProfile.mfa_secret_enc !== undefined ? withProfile.mfa_secret_enc : mfaFb.secretEnc,
          mfa_enabled: withProfile.mfa_enabled !== undefined ? withProfile.mfa_enabled : mfaFb.enabled,
          mfa_recovery_hashes: withProfile.mfa_recovery_hashes !== undefined ? withProfile.mfa_recovery_hashes : mfaFb.recoveryHashes,
          mfa_last_step: withProfile.mfa_last_step !== undefined ? withProfile.mfa_last_step : mfaFb.lastStep,
        }
      : withProfile;
    if (!withMfa.blocked) return withMfa;
    const fb = fallbackUserSuspensions.get(uid);
    return {
      ...withMfa,
      blocked_by_name: withMfa.blocked_by_name || fb?.name || null,
      blocked_by_role: withMfa.blocked_by_role || fb?.role || null,
      blocked_by_username: withMfa.blocked_by_username || fb?.username || null,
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
      return withUserSuspensionFallback(await selectOne(`/users?id=eq.${safeId(id)}&select=*&limit=1`));
    },

    async getAccountState(role, campaignId = null) {
      return getAccountState(role, campaignId);
    },

    async createSession({ tokenHash, userId, csrfToken, expiresAt, lastSeenAt = Date.now(), reauthAt = Date.now(), uaHash = null, ipPrefix = null, mfaVerified = false }) {
      const fullBody = {
        token_hash: tokenHash,
        user_id: userId,
        csrf_token: csrfToken,
        expires_at: expiresAt,
        last_seen_at: lastSeenAt,
        reauth_at: reauthAt,
        ua_hash: uaHash,
        ip_prefix: ipPrefix,
        mfa_verified: Boolean(mfaVerified),
      };
      try {
        await request('/sessions', { method: 'POST', prefer: 'return=minimal', body: fullBody });
      } catch (err) {
        if (!isMissingMfaOrSessionCols(err)) throw err;
        fallbackSessionMeta.set(tokenHash, {
          last_seen_at: lastSeenAt,
          reauth_at: reauthAt,
          ua_hash: uaHash,
          ip_prefix: ipPrefix,
          mfa_verified: Boolean(mfaVerified),
        });
        await request('/sessions', {
          method: 'POST',
          prefer: 'return=minimal',
          body: { token_hash: tokenHash, user_id: userId, csrf_token: csrfToken, expires_at: expiresAt },
        });
      }
    },

    async getSessionRow(tokenHash) {
      let row;
      try {
        row = await selectOne(`/sessions?token_hash=eq.${encodeURIComponent(tokenHash)}&select=csrf_token,expires_at,last_seen_at,reauth_at,ua_hash,ip_prefix,mfa_verified,user:users(*)&limit=1`);
      } catch (err) {
        if (!isMissingMfaOrSessionCols(err)) throw err;
        row = await selectOne(`/sessions?token_hash=eq.${encodeURIComponent(tokenHash)}&select=csrf_token,expires_at,user:users(*)&limit=1`);
      }
      if (!row?.user) return null;
      const mergedUser = withUserFallbacks(row.user);
      const fb = fallbackSessionMeta.get(tokenHash);
      return {
        ...mergedUser,
        id: Number(mergedUser.id),
        csrf_token: row.csrf_token,
        expires_at: Number(row.expires_at),
        last_seen_at: row.last_seen_at ?? fb?.last_seen_at ?? null,
        reauth_at: row.reauth_at ?? fb?.reauth_at ?? null,
        ua_hash: row.ua_hash ?? fb?.ua_hash ?? null,
        ip_prefix: row.ip_prefix ?? fb?.ip_prefix ?? null,
        mfa_verified: Boolean(row.mfa_verified ?? fb?.mfa_verified ?? false),
      };
    },

    async touchSession(tokenHash, { lastSeenAt = null, reauthAt = null } = {}) {
      const body = {};
      if (lastSeenAt !== null) body.last_seen_at = lastSeenAt;
      if (reauthAt !== null) body.reauth_at = reauthAt;
      if (!Object.keys(body).length) return;
      const prev = fallbackSessionMeta.get(tokenHash);
      if (prev) fallbackSessionMeta.set(tokenHash, { ...prev, ...body });
      try {
        await request(`/sessions?token_hash=eq.${encodeURIComponent(tokenHash)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body,
        });
      } catch (err) {
        if (!isMissingMfaOrSessionCols(err)) throw err;
        fallbackSessionMeta.set(tokenHash, { ...(prev || {}), ...body });
      }
    },

    async setUserMfaPending(userId, secretEnc) {
      const uid = Number(userId);
      const next = { secretEnc, enabled: false, recoveryHashes: null, lastStep: null };
      try {
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { mfa_secret_enc: secretEnc, mfa_enabled: false, mfa_recovery_hashes: null, mfa_last_step: null },
        });
        fallbackUserMfa.delete(uid);
      } catch (err) {
        if (!isMissingMfaOrSessionCols(err)) throw err;
        fallbackUserMfa.set(uid, next);
      }
    },

    async enableUserMfa(userId, { secretEnc, recoveryHashes, lastStep = null }) {
      const uid = Number(userId);
      const hashesJson = JSON.stringify(recoveryHashes || []);
      try {
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { mfa_secret_enc: secretEnc, mfa_enabled: true, mfa_recovery_hashes: hashesJson, mfa_last_step: lastStep },
        });
        fallbackUserMfa.delete(uid);
      } catch (err) {
        if (!isMissingMfaOrSessionCols(err)) throw err;
        fallbackUserMfa.set(uid, { secretEnc, enabled: true, recoveryHashes: hashesJson, lastStep });
      }
    },

    async disableUserMfa(userId) {
      const uid = Number(userId);
      fallbackUserMfa.delete(uid);
      try {
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { mfa_secret_enc: null, mfa_enabled: false, mfa_recovery_hashes: null, mfa_last_step: null },
        });
      } catch (err) {
        if (!isMissingMfaOrSessionCols(err)) throw err;
      }
    },

    async updateUserMfaState(userId, { lastStep = undefined, recoveryHashes = undefined } = {}) {
      const uid = Number(userId);
      const body = {};
      if (lastStep !== undefined) body.mfa_last_step = lastStep;
      if (recoveryHashes !== undefined) body.mfa_recovery_hashes = JSON.stringify(recoveryHashes);
      if (!Object.keys(body).length) return;
      const prev = fallbackUserMfa.get(uid);
      if (prev) {
        fallbackUserMfa.set(uid, {
          ...prev,
          ...(lastStep !== undefined ? { lastStep } : {}),
          ...(recoveryHashes !== undefined ? { recoveryHashes: JSON.stringify(recoveryHashes) } : {}),
        });
      }
      try {
        await request(`/users?id=eq.${uid}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body,
        });
      } catch (err) {
        if (!isMissingMfaOrSessionCols(err)) throw err;
      }
    },

    async deleteSession(tokenHash) {
      fallbackSessionMeta.delete(tokenHash);
      await request(`/sessions?token_hash=eq.${encodeURIComponent(tokenHash)}`, { method: 'DELETE' });
    },

    async deleteUserSessions(userId, exceptTokenHash = null) {
      const uid = safeId(userId);
      const filter = exceptTokenHash
        ? `/sessions?user_id=eq.${uid}&token_hash=neq.${encodeURIComponent(exceptTokenHash)}`
        : `/sessions?user_id=eq.${uid}`;
      await request(filter, { method: 'DELETE' });
    },

    async deleteSessionsByRole(role) {
      const user = await selectOne(`/users?role=eq.${encodeURIComponent(role)}&select=id&limit=1`);
      if (user) await request(`/sessions?user_id=eq.${Number(user.id)}`, { method: 'DELETE' });
    },

    async deleteNonAdminSessions(campaignId = null) {
      const filter = campaignId ? `&campaign_id=eq.${safeId(campaignId)}` : '';
      const users = await selectAll(`/users?role=neq.global_admin${filter}&select=id`);
      if (!users.length) return;
      for (let i = 0; i < users.length; i += 100) {
        const ids = users.slice(i, i + 100).map((u) => safeId(u.id)).join(',');
        await request(`/sessions?user_id=in.(${ids})`, { method: 'DELETE' });
      }
    },

    async updateUserPassword(userId, passwordHash, mustChangePassword) {
      await request(`/users?id=eq.${safeId(userId)}`, {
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
      const cid = safeId(id);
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
      const cid = safeId(id);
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

    async listTeam(campaignId = null) {
      const filter = campaignId ? `&campaign_id=eq.${Number(campaignId)}` : '';
      const rows = await selectAll(`/users?role=in.(coordinator,leader,witness)${filter}&select=*`);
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

    async listSupporters(campaignId = null, filters = null) {
      const hydrate = async (rows) => {
        if (!rows.length) return [];
        const hasMunis = rows.some((r) => r.municipality_id);
        const hasLocs = rows.some((r) => r.locality_id);
        const leaderIds = [...new Set(rows.map((r) => r.assigned_leader_id).filter(Boolean).map(Number))];
        const [munis, locs, users] = await Promise.all([
          hasMunis ? selectAll('/municipalities?select=id,name') : Promise.resolve([]),
          hasLocs ? selectAll('/localities?select=id,name,kind') : Promise.resolve([]),
          leaderIds.length ? selectByIds('users', 'id', leaderIds, 'id,display_name,coordinator_id') : Promise.resolve([]),
        ]);
        const muniMap = new Map(munis.map((m) => [Number(m.id), m.name]));
        const locMap = new Map(locs.map((l) => [Number(l.id), l]));
        const userMap = new Map(users.map((u) => [Number(u.id), u]));
        return rows
          .filter((r) => {
            if (campaignId && Number(r.campaign_id) !== Number(campaignId)) return false;
            if (filters && typeof filters === 'object') {
              if (filters.assignedLeaderId && Number(r.assigned_leader_id) !== Number(filters.assignedLeaderId)) return false;
              if (filters.registeredByUserId !== undefined) {
                const lset = new Set((filters.assignedLeaderIds || []).map(Number));
                if (Number(r.registered_by_user_id) !== Number(filters.registeredByUserId) && !lset.has(Number(r.assigned_leader_id))) return false;
              }
              if (filters.status && String(r.status) !== String(filters.status)) return false;
              if (filters.municipalityId && Number(r.municipality_id) !== Number(filters.municipalityId)) return false;
              if (filters.pollingPlace && String(r.polling_place || '').trim().toLocaleLowerCase('es-CO') !== String(filters.pollingPlace).trim().toLocaleLowerCase('es-CO')) return false;
              if (filters.pollingTable && String(r.polling_table || '').trim().toLocaleLowerCase('es-CO') !== String(filters.pollingTable).trim().toLocaleLowerCase('es-CO')) return false;
            }
            return true;
          })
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
        const qp = ['select=*', 'order=id.desc'];
        if (campaignId) qp.push(`campaign_id=eq.${Number(campaignId)}`);
        if (filters && typeof filters === 'object') {
          if (filters.assignedLeaderId) qp.push(`assigned_leader_id=eq.${Number(filters.assignedLeaderId)}`);
          if (filters.status) qp.push(`status=eq.${encodeURIComponent(String(filters.status))}`);
          if (filters.municipalityId) qp.push(`municipality_id=eq.${Number(filters.municipalityId)}`);
          if (filters.cursor && Number(filters.cursor) > 0) qp.push(`id=lt.${Number(filters.cursor)}`);
          if (Number.isInteger(Number(filters.limit)) && Number(filters.limit) > 0) qp.push(`limit=${Number(filters.limit)}`);
          if (Number.isInteger(Number(filters.offset)) && Number(filters.offset) > 0) qp.push(`offset=${Number(filters.offset)}`);
        }
        const rows = await selectAll(`/supporters?${qp.join('&')}`);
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
      const target = String(documentNumber || '').trim();
      if (!target) return null;
      let row = null;
      try {
        row = await selectOne(`/supporters?campaign_id=eq.${Number(campaignId)}&document_number=ilike.${encodeURIComponent(escapeLike(target))}&select=id&limit=1`);
      } catch (error) {
        if (!isMissingSupportersTable(error)) throw error;
        const lower = target.toLowerCase();
        const found = [...fallbackSupporters.values()].find(
          (r) => Number(r.campaign_id) === Number(campaignId) && String(r.document_number || '').toLowerCase() === lower,
        );
        row = found ? { id: found.id } : null;
      }
      return row?.id ? this.findSupporterById(Number(row.id)) : null;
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
      const filter = campaignId ? `&campaign_id=eq.${safeId(campaignId)}` : '';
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
        if (!rows.length) return [];
        const witnessIds = [...new Set(rows.map((r) => Number(r.witness_user_id)).filter((n) => n > 0))];
        const hasMunis = rows.some((r) => r.municipality_id);
        const [munis, users] = await Promise.all([
          hasMunis ? selectAll('/municipalities?select=id,name') : Promise.resolve([]),
          witnessIds.length ? selectByIds('users', 'id', witnessIds, 'id,display_name,username') : Promise.resolve([]),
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
      const wid = Number(witnessUserId);
      let r = null;
      try {
        r = await selectOne(`/witness_assignments?witness_user_id=eq.${wid}&select=*&limit=1`);
      } catch (error) {
        if (!isMissingWitnessTable(error)) throw error;
        r = [...fallbackWitnessAssignments.values()].find((w) => Number(w.witness_user_id) === wid) || null;
      }
      if (!r) return null;
      const [wu, muni] = await Promise.all([
        selectOne(`/users?id=eq.${wid}&select=id,display_name,username&limit=1`),
        r.municipality_id ? selectOne(`/municipalities?id=eq.${Number(r.municipality_id)}&select=id,name&limit=1`) : Promise.resolve(null),
      ]);
      return {
        id: Number(r.id),
        campaignId: Number(r.campaign_id),
        witnessUserId: Number(r.witness_user_id),
        witnessName: wu?.display_name || '',
        witnessUsername: wu?.username || '',
        stationId: r.station_id ? Number(r.station_id) : null,
        municipalityId: r.municipality_id ? Number(r.municipality_id) : null,
        municipalityName: muni?.name || null,
        pollingPlace: r.polling_place,
        pollingTable: r.polling_table,
        attendanceStatus: r.attendance_status || 'pending',
        attendanceUpdatedByName: r.attendance_updated_by_name || null,
        attendanceUpdatedAt: r.attendance_updated_at || null,
        active: Boolean(r.active),
        assignedAt: r.assigned_at,
      };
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
