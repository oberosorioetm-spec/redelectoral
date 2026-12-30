import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { randomBytes, scrypt, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { createSupabaseRestStore } from './supabase-store.mjs';
import { buildXlsxBuffer } from './xlsx.mjs';
import { createSecurityGuard, isRequestHttps, encryptSecret, decryptSecret } from './security.mjs';
import {
  sanitizeJsonPayload,
  hasUnsafeControlChars,
  validateUsername,
  validatePassword,
  validateName,
  formatPersonName,
  validatePersonName,
  toPositiveInt,
  parseBoundedInt,
  normalizeSupporterDoc,
  validateDocumentText,
  validatePhone,
  validatePollingPlace,
  validatePollingTable,
  validateEnum,
  validateSyncSince,
  sanitizeSpreadsheetCell,
} from './validation.mjs';
import {
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  generateRecoveryCodes,
  consumeRecoveryCode,
} from './mfa.mjs';
import {
  normalizeRoutePath,
  isPublicAssetPath,
  isPublicPagePath,
  isPublicApiRoute,
  evaluateApiGuard,
  evaluatePageGuard,
  patchInitialHtml,
  PUBLIC_PAGE_FILES,
} from './route-guard.mjs';

const scryptAsync = promisify(scrypt);
const derivePassword = (password, salt) => scryptSync(password, salt, 64).toString('hex');
const derivePasswordAsync = async (password, salt) => (await scryptAsync(password, salt, 64)).toString('hex');
export const makePasswordHash = (password) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${derivePassword(password, salt)}`;
};
export const makePasswordHashAsync = async (password) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${await derivePasswordAsync(password, salt)}`;
};
export const verifyPassword = (password, stored) => {
  const [salt, expectedHex] = String(stored || '').split(':');
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(derivePassword(password, salt), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};
export const verifyPasswordAsync = async (password, stored) => {
  const [salt, expectedHex] = String(stored || '').split(':');
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(await derivePasswordAsync(password, salt), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};
let cachedDummyPasswordHash = null;
async function getDummyPasswordHashAsync() {
  if (!cachedDummyPasswordHash) {
    cachedDummyPasswordHash = await makePasswordHashAsync('dummy-timing-shield-red-electoral-2026!');
  }
  return cachedDummyPasswordHash;
}

const cookieName = 'red_session';
const sessionHours = 12;
const TEAM_ROLES = new Set(['coordinator', 'leader', 'witness']);
const LOCALITY_KINDS = new Set(['barrio', 'vereda']);

const parseCookies = (header = '') => Object.fromEntries(header.split(';').map((part) => {
  const index = part.indexOf('=');
  if (index < 0) return ['', ''];
  const key = part.slice(0, index).trim();
  const rawVal = part.slice(index + 1).trim();
  try {
    return [key, decodeURIComponent(rawVal)];
  } catch {
    return [key, ''];
  }
}));
const tokenDigest = (token) => createHash('sha256').update(token).digest('hex');
const computeUaHash = (req) => {
  const ua = String(req?.headers?.['user-agent'] || '').trim().toLowerCase();
  return ua ? createHash('sha256').update(ua).digest('hex') : '';
};
const computeIpPrefix = (ip = '') => {
  const clean = String(ip || '').trim();
  if (!clean || clean === 'unknown') return 'unknown';
  if (clean.includes(':')) return clean.split(':').slice(0, 3).join(':') + '::/48';
  const parts = clean.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.0/24` : 'unknown';
};
const parseRecoveryHashes = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const sendJson = (res, status, value, extraHeaders = {}) => {
  const body = JSON.stringify(value);
  const timingHeader = (typeof res._redStartMs === 'number' && !('Server-Timing' in extraHeaders))
    ? { 'Server-Timing': `app;dur=${Math.max(0, performance.now() - res._redStartMs).toFixed(1)}` }
    : {};
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...timingHeader,
    ...extraHeaders,
  });
  res.end(body);
};
const fail = (res, status, message) => sendJson(res, status, { error: message });

const readJson = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  let totalBytes = 0;
  let settled = false;
  const finish = (fn, value) => {
    if (settled) return;
    settled = true;
    clearTimeout(bodyTimer);
    fn(value);
  };
  const bodyTimer = setTimeout(() => {
    finish(reject, Object.assign(new Error('Tiempo de espera agotado al leer la solicitud.'), { status: 408, expose: true }));
    req.destroy();
  }, 10_000);
  bodyTimer.unref?.();

  req.on('data', (chunk) => {
    if (settled) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    totalBytes += buf.length;
    if (totalBytes > 32_768) {
      chunks.length = 0;
      finish(reject, Object.assign(new Error('La solicitud es demasiado grande.'), { status: 413, expose: true }));
      req.resume();
      return;
    }
    chunks.push(buf);
  });
  req.on('end', () => {
    if (settled) return;
    const raw = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
    if (!raw) {
      finish(resolve, {});
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      finish(reject, Object.assign(new Error('No se pudo leer la solicitud.'), { status: 400, expose: true }));
      return;
    }
    try {
      finish(resolve, sanitizeJsonPayload(parsed));
    } catch (err) {
      finish(reject, err);
    }
  });
  req.on('error', (err) => finish(reject, err));
  req.on('close', () => {
    if (!settled) finish(reject, Object.assign(new Error('Conexión cerrada antes de completar la solicitud.'), { status: 400, expose: true }));
  });
});

const isSameCampaign = (session, targetCampaignId) =>
  Boolean(session?.user?.campaign_id) && Boolean(targetCampaignId) && Number(session.user.campaign_id) === Number(targetCampaignId);

const API_METHODS = new Set(['GET', 'POST']);
const API_AUTH_TYPES = new Set(['none', 'bearer', 'header']);

function parseMappedIpv4(host) {
  const dotted = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (dotted) return dotted[1];
  const hex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function isPrivateOrLoopbackHost(hostname) {
  const rawHost = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    !rawHost
    || rawHost === 'localhost'
    || rawHost.endsWith('.localhost')
    || rawHost.endsWith('.local')
    || rawHost.endsWith('.internal')
    || rawHost === 'metadata.goog'
    || rawHost === 'instance-data'
  ) return true;
  if (
    rawHost === '::1'
    || rawHost === '::'
    || rawHost === '0:0:0:0:0:0:0:1'
    || rawHost === '0:0:0:0:0:0:0:0'
    || /^fe[89ab][0-9a-f]:/.test(rawHost)
    || rawHost.startsWith('fc')
    || rawHost.startsWith('fd')
  ) return true;
  const host = parseMappedIpv4(rawHost) || rawHost;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [, a, b, c] = ipv4.map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 2) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

function validateApiUrl(value, allowPrivate = false) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 500) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (parsed.username || parsed.password) return null;
  const allowedProtocols = allowPrivate ? ['http:', 'https:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) return null;
  if (!allowPrivate && isPrivateOrLoopbackHost(parsed.hostname)) return null;
  return parsed.toString();
}

async function assertPublicDns(hostname, lookupFn) {
  if (isPrivateOrLoopbackHost(hostname)) {
    throw new Error('No se permiten direcciones internas o privadas.');
  }
  const records = await lookupFn(hostname, { all: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('No se pudo resolver el dominio de la API.');
  }
  for (const rec of records) {
    if (isPrivateOrLoopbackHost(rec?.address)) {
      throw new Error('El dominio de la API resuelve a una dirección interna no permitida.');
    }
  }
}

async function readLimitedResponseText(res, maxBytes = 65_536) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('La respuesta de la API excede el tamaño máximo permitido.');
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      total += buf.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('La respuesta de la API excede el tamaño máximo permitido.');
      }
      chunks.push(buf);
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks).toString('utf8');
}

function validateParamKey(value, fallback = 'documento') {
  const v = String(value ?? fallback).trim();
  return /^[a-zA-Z0-9._-]{1,50}$/.test(v) ? v : null;
}

function validateHeaderName(value) {
  const v = String(value || '').trim();
  return /^[a-zA-Z0-9-]{2,60}$/.test(v) ? v : null;
}

function publicApiConfig(row) {
  if (!row) return null;
  return {
    baseUrl: row.base_url,
    httpMethod: row.http_method,
    docParam: row.doc_param,
    authType: row.auth_type,
    authHeader: row.auth_header || '',
    hasToken: Boolean(row.auth_token),
    timeoutMs: Number(row.timeout_ms) || 6000,
    lastTestStatus: row.last_test_status || null,
    lastTestAt: row.last_test_at || null,
    lastTestHttpCode: row.last_test_http_code ?? null,
    lastTestMessage: row.last_test_message || null,
    lastTestResponse: row.last_test_response || null,
    updatedAt: row.updated_at || null,
  };
}

function extractDetectedFields(parsed) {
  if (!parsed || typeof parsed !== 'object') return [];
  const sample = Array.isArray(parsed) ? parsed[0] : (parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data) ? parsed.data : parsed);
  if (!sample || typeof sample !== 'object') return [];
  return Object.keys(sample).slice(0, 16);
}

async function probeElectoralApi(cfg, testDocument, fetchImpl, { encryptionKey = '', legacyEncryptionKey = '', allowPrivate = false, lookupFn = null } = {}) {
  const targetUrl = new URL(cfg.base_url);
  if (!allowPrivate) {
    if (targetUrl.protocol !== 'https:' || isPrivateOrLoopbackHost(targetUrl.hostname)) {
      return { status: 'error', httpCode: null, message: 'URL de API bloqueada por política de seguridad (SSRF/HTTPS).', responsePreview: '', detectedFields: [], parsed: null };
    }
    if (lookupFn) {
      try {
        await assertPublicDns(targetUrl.hostname, lookupFn);
      } catch (err) {
        return { status: 'error', httpCode: null, message: err?.message || 'Dominio de API no permitido.', responsePreview: '', detectedFields: [], parsed: null };
      }
    }
  }
  const plainToken = decryptSecret(cfg.auth_token, encryptionKey, legacyEncryptionKey);
  const headers = { Accept: 'application/json, text/plain;q=0.9, */*;q=0.8' };
  if (cfg.auth_type === 'bearer' && plainToken) {
    headers.Authorization = `Bearer ${plainToken}`;
  } else if (cfg.auth_type === 'header' && cfg.auth_header && plainToken) {
    headers[cfg.auth_header] = plainToken;
  }

  let body;
  if (cfg.http_method === 'POST') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ [cfg.doc_param]: testDocument });
  } else {
    targetUrl.searchParams.set(cfg.doc_param, testDocument);
  }

  try {
    const res = await fetchImpl(targetUrl.toString(), {
      method: cfg.http_method,
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(Number(cfg.timeout_ms) || 6000),
    });
    const rawText = (await readLimitedResponseText(res, 65_536)).slice(0, 8192);
    let parsed = null;
    try { parsed = JSON.parse(rawText); } catch { /* plain text */ }
    const preview = parsed ? JSON.stringify(parsed, null, 2).slice(0, 4000) : rawText.slice(0, 4000);
    const detectedFields = extractDetectedFields(parsed);
    const status = res.ok ? 'ok' : 'error';
    const message = res.ok ? `Conexión exitosa (HTTP ${res.status}).` : `La API respondió con HTTP ${res.status}.`;
    return { status, httpCode: res.status, message, responsePreview: preview, detectedFields, parsed };
  } catch (error) {
    const message = error?.name === 'TimeoutError'
      ? 'Tiempo de espera agotado al consultar la API.'
      : `No se pudo conectar con la API: ${error?.message || 'error de red'}`;
    return { status: 'error', httpCode: null, message, responsePreview: '', detectedFields: [], parsed: null };
  }
}

function summarizeSupporters(list) {
  const verifiedList = list.filter((s) => s.status === 'verified');
  const verified = verifiedList.length;
  const pending = list.filter((s) => s.status === 'pending').length;
  const invalid = list.filter((s) => s.status === 'invalid').length;
  const retired = list.filter((s) => s.status === 'retired').length;
  const voted = verifiedList.filter((s) => s.voted).length;
  return {
    total: list.length,
    eligible: verified + pending,
    verified,
    pending,
    invalid,
    retired,
    voted,
    pendingVote: verified - voted,
  };
}

function resolveSupporterComputedStatus({ municipalityId, pollingPlace, pollingTable }) {
  return municipalityId && pollingPlace && pollingTable ? 'verified' : 'pending';
}

function interpretElectoralLookup(probe) {
  if (probe.status !== 'ok' || !probe.parsed) {
    return {
      status: probe.httpCode === 404 ? 'not_found' : 'error',
      candidateResult: null,
      message: probe.httpCode === 404
        ? 'No se encontró resultado en la API electoral. Puedes guardar pendiente y completar manualmente.'
        : (probe.message || 'No fue posible consultar la API electoral. Completa los datos manualmente.'),
    };
  }

  if (probe.parsed && !Array.isArray(probe.parsed) && probe.parsed.ok === false) {
    return {
      status: 'not_found',
      candidateResult: null,
      message: 'La API no encontró información para ese documento.',
    };
  }

  let items = null;
  if (Array.isArray(probe.parsed)) {
    items = probe.parsed;
  } else if (probe.parsed && Array.isArray(probe.parsed.data)) {
    items = probe.parsed.data;
  } else if (probe.parsed && Array.isArray(probe.parsed.results)) {
    items = probe.parsed.results;
  }

  if (items) {
    if (items.length === 0) {
      return {
        status: 'not_found',
        candidateResult: null,
        message: 'La API no devolvió resultados para ese documento.',
      };
    }
    if (items.length > 1) {
      return {
        status: 'ambiguous',
        candidateResult: null,
        message: 'La API devolvió varios resultados ambiguos; por seguridad no se aplicó ninguno. Completa manualmente.',
      };
    }
  }

  const rawSample = items
    ? items[0]
    : (probe.parsed.data && typeof probe.parsed.data === 'object' ? probe.parsed.data : probe.parsed);
  if (!rawSample || typeof rawSample !== 'object') {
    return { status: 'not_found', candidateResult: null, message: 'Respuesta sin datos electorales reconocibles.' };
  }

  const pick = (...keys) => {
    for (const key of keys) {
      const val = rawSample[key];
      if (val !== undefined && val !== null && String(val).trim() !== '') return String(val).trim();
    }
    return null;
  };

  const firstName = pick('nombres', 'firstName', 'first_name');
  const lastName = pick('apellidos', 'lastName', 'last_name', 'apellido');
  const explicitFullName = pick('fullName', 'full_name', 'nombre_completo', 'nombre');
  const combinedName = [firstName, lastName].filter(Boolean).join(' ').trim();
  const rawFullName = explicitFullName || combinedName || null;
  const fullName = rawFullName ? formatPersonName(rawFullName) : null;

  let age = pick('edad', 'age');
  if (!age) {
    const birthRaw = pick('anio_nacimiento', 'año_nacimiento', 'birthYear', 'birth_year');
    const year = birthRaw ? parseInt(birthRaw, 10) : NaN;
    const currentYear = new Date().getFullYear();
    if (!Number.isNaN(year) && year > 1900 && year <= currentYear) {
      age = String(currentYear - year);
    }
  }

  const department = pick('departamento', 'department', 'depto');
  const municipalityName = pick('municipio', 'municipality', 'municipalityName', 'ciudad', 'municipio_nombre');
  const pollingPlace = pick('puesto', 'pollingPlace', 'polling_place', 'puesto_votacion', 'lugar');
  const pollingTable = pick('mesa', 'pollingTable', 'polling_table', 'numero_mesa');

  if (!fullName && !firstName && !lastName && !age && !department && !municipalityName && !pollingPlace && !pollingTable) {
    return { status: 'not_found', candidateResult: null, message: 'No hay datos electorales reconocibles en la respuesta de la API.' };
  }

  const complete = Boolean(pollingPlace && pollingTable);
  return {
    status: complete ? 'found' : 'partial',
    candidateResult: {
      firstName,
      lastName,
      fullName,
      age,
      department,
      municipalityName,
      pollingPlace,
      pollingTable,
    },
    message: complete
      ? 'Resultado único encontrado. Confírmalo para aplicarlo al registro.'
      : 'Resultado parcial: falta completar mesa o puesto manualmente.',
  };
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function getRuntimeEnv(options = {}) {
  if (options.env && typeof options.env === 'object') return options.env;
  return (typeof process !== 'undefined' && process && process.env) ? process.env : {};
}

function resolveStore(options, env) {
  if (options.store) return options.store;
  const explicitSupabase = options.supabaseUrl && options.supabaseSecretKey;
  const envUrl = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const envSecret = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (explicitSupabase || (!options.dbPath && envUrl && envSecret)) {
    return createSupabaseRestStore({
      url: options.supabaseUrl || envUrl,
      secretKey: options.supabaseSecretKey || envSecret,
      fetchImpl: options.fetchImpl,
    });
  }
  if (!options.dbPath && envUrl && !envSecret) {
    throw new Error('Falta SUPABASE_SECRET_KEY para conectar las consultas directamente con Supabase.');
  }
  if (!options.dbPath && (env.NODE_ENV === 'production' || env.RAILWAY_ENVIRONMENT) && env.ALLOW_LOCAL_SQLITE !== '1') {
    throw new Error('Configura SUPABASE_URL y SUPABASE_SECRET_KEY en producción para consultar credenciales en Supabase (o define ALLOW_LOCAL_SQLITE=1).');
  }
  if (typeof options.createSqliteStore !== 'function') {
    throw new Error('SQLite no está disponible en este entorno. Configura SUPABASE_URL y SUPABASE_SECRET_KEY.');
  }
  const dbPath = options.dbPath || env.RED_ELECTORAL_DB || join(options.rootDir || '.', '.data', 'campaign.sqlite');
  return options.createSqliteStore(dbPath);
}

export function createAppCore(options = {}) {
  const env = getRuntimeEnv(options);
  const {
    rootDir = '.',
    adminUser = env.RED_GLOBAL_ADMIN_USER || 'admin',
    adminPassword = env.RED_GLOBAL_ADMIN_PASSWORD || '',
    fetchImpl = fetch,
    allowPrivateApiUrls = env.ALLOW_PRIVATE_API_URLS === '1',
    quiet = false,
    readFile = null,
    dnsLookup = null,
    lazyBootstrap = false,
    enableSseHeartbeat = true,
    statelessSse = false,
    enablePruneTimer = enableSseHeartbeat,
    sessionIdleMinutes = Number(env.SESSION_IDLE_MINUTES ?? 15),
    reauthWindowMinutes = Number(env.REAUTH_WINDOW_MINUTES ?? 15),
    requireAdminMfa = env.REQUIRE_ADMIN_MFA === '1',
    lookupCacheTtlMs = Number(env.API_LOOKUP_CACHE_TTL_MS ?? 300_000),
    stateCacheTtlMs = Number(env.STATE_CACHE_TTL_MS ?? 2_000),
    refCacheTtlMs = Number(env.REF_CACHE_TTL_MS ?? 5_000),
  } = options;
  const sessionIdleMs = Math.max(0, Number(sessionIdleMinutes) || 0) * 60_000;
  const reauthWindowMs = Math.max(0, Number(reauthWindowMinutes) || 0) * 60_000;
  const lastLoginMeta = new Map();
  const MAX_LOGIN_META_ENTRIES = 25_000;
  const lookupCache = new Map();
  const lookupInFlight = new Map();
  const MAX_LOOKUP_CACHE_ENTRIES = 500;
  const statePayloadCache = new Map();
  const statePayloadInFlight = new Map();
  const MAX_STATE_CACHE_ENTRIES = 5_000;
  const refDataCache = new Map();
  const staticFileCache = new Map();
  const MAX_STATIC_CACHE_ENTRIES = 32;
  const requestSessionCache = new WeakMap();
  const requestFineInvalidated = new WeakSet();
  let stateCacheGeneration = 0;
  const stateCacheGenByCampaign = new Map();
  const stateCacheGenByUser = new Map();
  let liveEventSeq = 0;

  const getCachedRef = async (key, loader) => {
    if (refCacheTtlMs <= 0) return loader();
    const now = Date.now();
    const hit = refDataCache.get(key);
    if (hit && hit.expiresAt > now) return hit.value;
    const value = await loader();
    setBoundedCache(refDataCache, key, { value, expiresAt: Date.now() + refCacheTtlMs }, 200);
    return value;
  };

  const invalidateRefCache = () => {
    refDataCache.clear();
  };

  const invalidateStateCache = (target = null) => {
    if (target && typeof target === 'object' && target.campaignId) {
      const cid = Number(target.campaignId);
      const leaderSet = new Set((target.affectedLeaderIds || []).map(Number).filter((n) => n > 0));
      for (const lid of leaderSet) {
        stateCacheGenByUser.set(lid, (stateCacheGenByUser.get(lid) || 0) + 1);
      }
      const suffix = `:${cid}`;
      for (const key of statePayloadCache.keys()) {
        if (key.includes(':global_admin:')) {
          statePayloadCache.delete(key);
          continue;
        }
        if (!key.endsWith(suffix)) continue;
        if (key.includes(':leader:')) {
          const uid = Number(key.slice(0, key.indexOf(':')));
          if (leaderSet.has(uid)) statePayloadCache.delete(key);
        } else {
          statePayloadCache.delete(key);
        }
      }
      return;
    }
    const cid = target ? Number(target) : 0;
    if (cid > 0) {
      stateCacheGenByCampaign.set(cid, (stateCacheGenByCampaign.get(cid) || 0) + 1);
      const suffix = `:${cid}`;
      for (const key of statePayloadCache.keys()) {
        if (key.endsWith(suffix) || key.includes(':global_admin:')) {
          statePayloadCache.delete(key);
        }
      }
      return;
    }
    stateCacheGeneration += 1;
    stateCacheGenByCampaign.clear();
    stateCacheGenByUser.clear();
    statePayloadCache.clear();
  };

  const setBoundedCache = (cache, key, value, maxEntries) => {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    while (cache.size > maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  };

  const isBackgroundSyncRequest = (req, url) => {
    const reqPath = normalizeRoutePath(url?.pathname || String(req?.url || '').split('?')[0]);
    if (reqPath === '/api/events' || reqPath === '/api/session/check') return true;
    if (reqPath === '/api/state' && (url?.searchParams?.get('sync') === '1' || req?.headers?.['x-red-sync'] === 'background')) {
      return true;
    }
    return false;
  };

  const computeSyncSignature = (payload) => {
    if (!payload || !payload.user) return '';
    const { csrf, syncSignature, serverTs, sessionMeta, ...stable } = payload;
    return createHash('sha256').update(JSON.stringify(stable)).digest('hex').slice(0, 24);
  };

  const publicDir = join(rootDir, 'public');
  const store = resolveStore(options, env);
  const encryptionKey = String(options.encryptionKey ?? env.APP_ENCRYPTION_KEY ?? env.SUPABASE_SECRET_KEY ?? '');
  const legacyEncryptionKey = String(options.legacyEncryptionKey ?? env.SUPABASE_SECRET_KEY ?? '');
  const activeDnsLookup = dnsLookup || null;
  const maxSsePerUser = Number(options.maxSsePerUser ?? 5);
  const maxSseGlobal = Number(options.maxSseGlobal ?? 500);
  const security = createSecurityGuard({
    enforceHttps: options.enforceHttps,
    trustProxy: options.trustProxy,
    rateLimits: options.rateLimits,
    turnstileSecretKey: options.turnstileSecretKey,
    fetchImpl,
    quiet,
    enablePruneTimer,
    env,
  });
  const sseClients = new Set();
  const pageviewCounts = new Map();
  const ALLOWED_METRIC_PATHS = new Set(['/', '/privacidad.html', '/terminos.html']);

  function emitLiveUpdate({ campaignId = null, topic = 'campaign', notifyAdmin = false, notifyAllCampaigns = false, affectedLeaderIds = null } = {}) {
    if (topic === 'campaigns' || topic === 'territories' || topic === 'team' || notifyAllCampaigns) {
      invalidateRefCache();
    }
    if (notifyAllCampaigns || !campaignId) invalidateStateCache(null);
    else if (Array.isArray(affectedLeaderIds)) invalidateStateCache({ campaignId: Number(campaignId), affectedLeaderIds });
    else invalidateStateCache(Number(campaignId));
    if (!sseClients.size) return;
    const cid = campaignId ? Number(campaignId) : null;
    const seq = ++liveEventSeq;
    const frame = `id: ${seq}\nevent: update\ndata: ${JSON.stringify({ type: 'sync', seq, topic, campaignId: cid, ts: Date.now() })}\n\n`;
    for (const client of sseClients) {
      if (client.res.writableEnded || client.res.destroyed) {
        sseClients.delete(client);
        continue;
      }
      if (client.role === 'global_admin') {
        if (notifyAdmin) client.res.write(frame);
        continue;
      }
      if (notifyAllCampaigns || (cid !== null && Number(client.campaignId) === cid)) {
        client.res.write(frame);
      }
    }
  }

  const sseHeartbeat = enableSseHeartbeat
    ? setInterval(() => {
        for (const client of sseClients) {
          if (client.res.writableEnded || client.res.destroyed) {
            sseClients.delete(client);
          } else {
            try { client.res.write(': keepalive\n\n'); } catch { sseClients.delete(client); }
          }
        }
      }, 25000)
    : null;
  sseHeartbeat?.unref?.();

  let readyPromise = null;
  function ensureReady() {
    if (!readyPromise) {
      readyPromise = (async () => {
        const username = adminUser.trim();
        const password = adminPassword || randomBytes(18).toString('base64url');
        const created = await store.ensureBootstrapAdmin({
          username,
          passwordHash: await makePasswordHashAsync(password),
        });
        if (created && !adminPassword && !quiet) {
          console.log(`Admin global inicial creado para el usuario "${username}". Configura RED_GLOBAL_ADMIN_PASSWORD en el entorno antes del primer arranque.`);
        }
      })().catch((err) => {
        readyPromise = null;
        throw err;
      });
    }
    return readyPromise;
  }
  const ready = lazyBootstrap ? Promise.resolve() : ensureReady();

  const safeUser = (user) => ({
    id: Number(user.id),
    displayName: formatPersonName(user.display_name),
    username: user.username,
    role: user.role,
    goalTarget: Number(user.goal_target || 0),
    mustChangePassword: Boolean(user.must_change_password),
    mfaEnabled: Boolean(user.mfa_enabled),
    mfaEnrollmentRequired: Boolean(requireAdminMfa && user.role === 'global_admin' && !user.mfa_enabled),
  });

  async function getSession(req, { touchActivity = true } = {}) {
    if (req && typeof req === 'object') {
      const cached = requestSessionCache.get(req);
      if (cached) return cached.session;
    }
    const token = parseCookies(req.headers.cookie)[cookieName];
    if (!token) {
      if (req && typeof req === 'object') requestSessionCache.set(req, { session: null });
      return null;
    }
    const digest = tokenDigest(token);
    const row = await store.getSessionRow(digest);
    const now = Date.now();
    if (!row || Number(row.expires_at) < now || row.blocked) {
      if (row) await store.deleteSession(digest);
      if (req && typeof req === 'object') requestSessionCache.set(req, { session: null });
      return null;
    }
    if (sessionIdleMs > 0 && row.last_seen_at && now - Number(row.last_seen_at) > sessionIdleMs) {
      await store.deleteSession(digest);
      disconnectUserSse(Number(row.id));
      security.logEvent('session_idle_expired', { userId: Number(row.id), ip: security.getClientIp(req), status: 401 });
      if (req && typeof req === 'object') requestSessionCache.set(req, { session: null });
      return null;
    }
    const currentUaHash = computeUaHash(req);
    if (row.ua_hash && currentUaHash && row.ua_hash !== currentUaHash) {
      await store.deleteSession(digest);
      disconnectUserSse(Number(row.id));
      security.logEvent('session_hijack_suspected', { userId: Number(row.id), ip: security.getClientIp(req), status: 401 });
      if (req && typeof req === 'object') requestSessionCache.set(req, { session: null });
      return null;
    }
    if (row.role !== 'global_admin' && row.campaign_id) {
      const campaign = await getCachedRef(`camp:${Number(row.campaign_id)}`, () => store.findCampaignById(Number(row.campaign_id)));
      if (campaign?.status === 'suspended') {
        await store.deleteSession(digest);
        disconnectUserSse(Number(row.id));
        if (req && typeof req === 'object') requestSessionCache.set(req, { session: null });
        return null;
      }
    }
    let lastSeenAt = row.last_seen_at ? Number(row.last_seen_at) : now;
    if (touchActivity && typeof store.touchSession === 'function' && (!row.last_seen_at || now - lastSeenAt > 30_000)) {
      await store.touchSession(digest, { lastSeenAt: now }).catch(() => {});
      lastSeenAt = now;
    }
    const idleRemainingMs = sessionIdleMs > 0
      ? Math.max(0, sessionIdleMs - (now - lastSeenAt))
      : null;
    const sessionObj = {
      token,
      csrf: row.csrf_token,
      user: row,
      lastSeenAt,
      idleRemainingMs,
      reauthAt: row.reauth_at ? Number(row.reauth_at) : 0,
      mfaVerified: Boolean(row.mfa_verified),
    };
    if (req && typeof req === 'object') requestSessionCache.set(req, { session: sessionObj });
    return sessionObj;
  }

  function requireRecentReauth(req, res, session) {
    if (reauthWindowMs <= 0) return true;
    const age = Date.now() - Number(session?.reauthAt || 0);
    if (age <= reauthWindowMs) return true;
    security.logEvent('reauth_required', {
      userId: Number(session?.user?.id || 0),
      ip: security.getClientIp(req),
      path: String(req.url || '').split('?')[0],
      status: 428,
    });
    sendJson(res, 428, {
      error: 'Confirma tu contraseña nuevamente para ejecutar esta operación crítica.',
      reauthRequired: true,
    });
    return false;
  }

  function disconnectUserSse(userId) {
    const uid = Number(userId);
    for (const client of sseClients) {
      if (client.userId === uid) {
        sseClients.delete(client);
        try { client.res.end(); } catch { /* ignore */ }
      }
    }
  }

  async function requireSession(req, res, roles = null, allowPasswordChange = false, options = {}) {
    const reqPath = String(req.url || '').split('?')[0];
    const ip = security.getClientIp(req);
    const session = await getSession(req, { touchActivity: options.touchActivity !== false });
    if (!session) {
      security.logEvent('unauthorized_access', { ip, path: reqPath, method: req.method, status: 401 });
      fail(res, 401, 'Inicia sesión para continuar.');
      return null;
    }
    if (session.user.must_change_password && !allowPasswordChange) { fail(res, 428, 'Cambia tu contraseña temporal para continuar.'); return null; }
    if (roles && !roles.includes(session.user.role)) {
      security.logEvent('forbidden_role', { userId: Number(session.user.id), role: session.user.role, ip, path: reqPath, method: req.method, status: 403 });
      fail(res, 403, 'Tu cuenta no tiene permiso para esta acción.');
      return null;
    }
    if (req.method !== 'GET' && req.headers['x-csrf-token'] !== session.csrf) {
      security.logEvent('csrf_failed', { userId: Number(session.user.id), ip, path: reqPath, method: req.method, status: 403 });
      fail(res, 403, 'Actualiza la página e inténtalo de nuevo.');
      return null;
    }
    if (reqPath !== '/api/events') {
      const userRate = security.checkUserRateLimit(Number(session.user.id));
      if (!userRate.allowed) {
        security.logEvent('user_rate_limit_exceeded', { userId: Number(session.user.id), ip, path: reqPath, status: 429 });
        sendJson(
          res,
          429,
          { error: `Demasiadas solicitudes de tu cuenta. Espera ${userRate.retryAfterSec} segundos.` },
          { 'Retry-After': String(userRate.retryAfterSec) },
        );
        return null;
      }
    }
    return session;
  }

  async function logAudit(session, campaignId, { action, entityType, entityId = null, summary, details = null, affectedLeaderIds = null, emitLive = true }) {
    const resolvedCampaignId = campaignId
      ? Number(campaignId)
      : (session?.user?.campaign_id ? Number(session.user.campaign_id) : null);
    try {
      await store.recordAuditEvent({
        campaignId: resolvedCampaignId,
        actorUserId: session?.user?.id ? Number(session.user.id) : null,
        actorName: session?.user?.display_name || 'Sistema',
        actorRole: session?.user?.role || 'system',
        action,
        entityType,
        entityId,
        summary,
        details,
      });
    } catch {
      // Non-blocking audit logging fallback
    }
    if (!emitLive) return;
    const topic = (action === 'supporter_voted' || action === 'supporter_vote_undone')
      ? 'sweep'
      : (entityType === 'supporter' ? 'supporters' : (entityType || 'campaign'));
    emitLiveUpdate({
      campaignId: resolvedCampaignId,
      topic,
      notifyAdmin: entityType === 'team',
      affectedLeaderIds,
    });
  }

  const ALLOWED_LOOKUP_STATUSES = new Set(['none', 'found', 'partial', 'not_found', 'ambiguous', 'error', 'not_configured', 'duplicate']);
  const ALLOWED_EXPORT_FORMATS = new Set(['', 'csv', 'xlsx']);

  const enforceOpRateLimit = (res, req, session, result, eventName, label) => {
    if (result?.allowed) return true;
    security.logEvent(eventName, {
      userId: session?.user?.id ? Number(session.user.id) : null,
      ip: security.getClientIp(req),
      path: String(req.url || '').split('?')[0],
      status: 429,
    });
    sendJson(
      res,
      429,
      { error: `${label} Espera ${result.retryAfterSec} segundos.` },
      { 'Retry-After': String(result.retryAfterSec) },
    );
    return false;
  };

  const enforceMutationLoop = (req, res, session, body) => {
    const actorKey = session?.user?.id ? `user:${Number(session.user.id)}` : `ip:${security.getClientIp(req)}`;
    const reqPath = String(req.url || '').split('?')[0];
    const sig = createHash('sha256').update(`${req.method}:${reqPath}:${JSON.stringify(body)}`).digest('hex').slice(0, 16);
    const check = security.checkMutationLoop(actorKey, sig);
    return enforceOpRateLimit(res, req, session, check, 'mutation_loop_blocked', 'Solicitud repetida detectada.');
  };

  const readCheckedJson = async (req) => {
    const parsed = await readJson(req);
    const wafResult = security.checkPayloadWaf(parsed);
    if (wafResult.blocked) {
      const ip = security.getClientIp(req);
      const reqPath = String(req.url || '').split('?')[0];
      security.logEvent('waf_payload_blocked', { rule: wafResult.rule, ip, path: reqPath, status: wafResult.status });
      security.recordAttackStrike(ip, 'waf_payload_blocked');
      throw Object.assign(new Error(wafResult.message), { status: wafResult.status, expose: true });
    }
    return parsed;
  };

  async function handleApi(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/health') {
      try {
        await ensureReady();
        return sendJson(res, 200, { ok: true, backend: store.kind });
      } catch {
        return sendJson(res, 503, { ok: false, backend: store.kind });
      }
    }
    const route = `${req.method} ${url.pathname}`;

    if (route === 'POST /api/metrics/event') {
      const body = await readCheckedJson(req);
      const rawPath = String(body?.path || '/').split('?')[0];
      if (body?.event === 'pageview' && ALLOWED_METRIC_PATHS.has(rawPath)) {
        pageviewCounts.set(rawPath, (pageviewCounts.get(rawPath) || 0) + 1);
      }
      return sendJson(res, 202, { ok: true });
    }

    await ensureReady();

    if (route === 'GET /api/metrics/summary') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      const byPath = Object.fromEntries(pageviewCounts.entries());
      const total = Object.values(byPath).reduce((sum, n) => sum + n, 0);
      return sendJson(res, 200, { ok: true, total, byPath });
    }

    if (route === 'GET /api/events') {
      const session = await getSession(req, { touchActivity: false });
      if (!session) return fail(res, 401, 'Inicia sesión para continuar.');
      if (session.user.must_change_password) return fail(res, 428, 'Cambia tu contraseña temporal para continuar.');
      const userId = Number(session.user.id);
      let userSseCount = 0;
      for (const existing of sseClients) {
        if (existing.userId === userId) userSseCount += 1;
      }
      if (userSseCount >= maxSsePerUser || sseClients.size >= maxSseGlobal) {
        security.logEvent('sse_limit_exceeded', { userId, userSseCount, totalSse: sseClients.size, ip: security.getClientIp(req), status: 429 });
        return sendJson(res, 429, { error: 'Límite de conexiones en vivo alcanzado.' }, { 'Retry-After': '10' });
      }
      const campaign = session.user.role === 'global_admin' ? null : await resolveSessionCampaign(session);
      const campaignId = campaign?.id
        ? Number(campaign.id)
        : (session.user.campaign_id ? Number(session.user.campaign_id) : null);
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      res.socket?.setNoDelay?.(true);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      const client = {
        res,
        userId: Number(session.user.id),
        role: session.user.role,
        campaignId,
      };
      if (statelessSse) {
        res.write(`retry: 15000\nevent: ready\ndata: ${JSON.stringify({ ok: true, role: client.role, campaignId: client.campaignId, stateless: true, ts: Date.now() })}\n\n`);
        res.end();
        return;
      }
      sseClients.add(client);
      res.write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ ok: true, role: client.role, campaignId: client.campaignId, ts: Date.now() })}\n\n`);
      req.on('close', () => { sseClients.delete(client); });
      res.on('error', () => { sseClients.delete(client); });
      return;
    }

    if (route === 'POST /api/login') {
      const body = await readCheckedJson(req);
      const clientIp = security.getClientIp(req);
      const username = String(body.username || '').trim();
      if (String(body.website || '').trim() !== '') {
        security.recordLoginFailure(clientIp, username);
        security.logEvent('bot_honeypot', { ip: clientIp, path: url.pathname, status: 403 });
        security.recordAttackStrike(clientIp, 'bot_honeypot');
        return fail(res, 403, 'Solicitud bloqueada por protección antibots.');
      }
      const rateLimit = security.checkLoginRateLimit(clientIp, username);
      if (!rateLimit.allowed) {
        security.logEvent('login_rate_limit', { ip: clientIp, path: url.pathname, status: 429 });
        return sendJson(
          res,
          429,
          { error: `Demasiados intentos fallidos. Espera ${rateLimit.retryAfterSec} segundos e inténtalo de nuevo.` },
          { 'Retry-After': String(rateLimit.retryAfterSec) },
        );
      }
      if (security.turnstileEnabled) {
        const tsCheck = await security.verifyTurnstile(body.turnstileToken, clientIp);
        if (!tsCheck.ok) {
          security.logEvent('turnstile_failed', { ip: clientIp, path: url.pathname, status: 403 });
          return fail(res, 403, tsCheck.message);
        }
      }
      const password = String(body.password || '');
      const validFormatUsername = validateUsername(username);
      const user = validFormatUsername ? await store.findUserByUsername(validFormatUsername) : null;
      const validPassword = await verifyPasswordAsync(password, user ? user.password_hash : await getDummyPasswordHashAsync());
      if (!user || !validPassword) {
        security.recordLoginFailure(clientIp, username);
        security.logEvent('login_failed', { ip: clientIp, path: url.pathname, status: 401 });
        await logAudit(
          { user: { id: user?.id || null, display_name: validFormatUsername || 'Anónimo', role: user?.role || 'anonymous', campaign_id: user?.campaign_id || null } },
          user?.campaign_id ? Number(user.campaign_id) : null,
          {
            action: 'auth_login_failed',
            entityType: 'security',
            entityId: user?.id ? Number(user.id) : null,
            summary: 'Intento de inicio de sesión fallido',
            details: `Motivo: credenciales inválidas · Red: ${computeIpPrefix(clientIp)}`,
            emitLive: false,
          },
        );
        return fail(res, 401, 'Usuario o contraseña incorrectos.');
      }
      const roleLabels = {
        global_admin: 'Admin global',
        candidate: 'Candidato',
        chief: 'Jefe de campaña',
        coordinator: 'Coordinador',
        leader: 'Líder',
        witness: 'Testigo',
      };
      if (user.blocked) {
        const byName = user.blocked_by_name || null;
        const byRole = user.blocked_by_role ? (roleLabels[user.blocked_by_role] || user.blocked_by_role) : null;
        const byUsername = user.blocked_by_username || null;
        const actorDisplay = byName
          ? `${byName}${byRole ? ` (${byRole})` : ''}`
          : 'la administración de la campaña';
        await logAudit(
          { user: { id: Number(user.id), display_name: user.display_name, role: user.role, campaign_id: user.campaign_id || null } },
          user.campaign_id ? Number(user.campaign_id) : null,
          {
            action: 'auth_login_failed',
            entityType: 'security',
            entityId: Number(user.id),
            summary: `Inicio de sesión bloqueado para @${user.username}`,
            details: `Motivo: cuenta suspendida · Red: ${computeIpPrefix(clientIp)}`,
            emitLive: false,
          },
        );
        return sendJson(res, 401, {
          error: `Tu cuenta fue suspendida por ${actorDisplay}.`,
          suspended: {
            scope: 'account',
            byName: byName || 'Administración',
            byRole,
            byUsername,
          },
        });
      }
      if (user.role !== 'global_admin') {
        const campaign = user.campaign_id
          ? await store.findCampaignById(Number(user.campaign_id))
          : await store.getCampaign();
        if (campaign?.status === 'suspended') {
          const byName = campaign.suspended_by_name || 'Admin global';
          const byRole = campaign.suspended_by_role ? (roleLabels[campaign.suspended_by_role] || campaign.suspended_by_role) : 'Admin global';
          await logAudit(
            { user: { id: Number(user.id), display_name: user.display_name, role: user.role, campaign_id: Number(campaign.id) } },
            Number(campaign.id),
            {
              action: 'auth_login_failed',
              entityType: 'security',
              entityId: Number(user.id),
              summary: `Inicio de sesión bloqueado para @${user.username}`,
              details: `Motivo: campaña suspendida · Red: ${computeIpPrefix(clientIp)}`,
              emitLive: false,
            },
          );
          return sendJson(res, 403, {
            error: `La campaña "${campaign.name}" fue suspendida por ${byName} (${byRole}).`,
            suspended: {
              scope: 'campaign',
              campaignName: campaign.name,
              byName,
              byRole,
              byUsername: null,
            },
          });
        }
      }
      let mfaVerified = false;
      if (user.mfa_enabled) {
        const totpCode = String(body.totpCode || '').trim();
        const recoveryCode = String(body.recoveryCode || '').trim();
        if (!totpCode && !recoveryCode) {
          return sendJson(res, 200, { mfaRequired: true, methods: ['totp', 'recovery_code'] });
        }
        const mfaSecret = decryptSecret(user.mfa_secret_enc, encryptionKey, legacyEncryptionKey);
        if (!mfaSecret) {
          security.logEvent('mfa_secret_unavailable', { userId: Number(user.id), ip: clientIp, status: 500 });
          return fail(res, 500, 'No se pudo verificar el segundo factor en este momento.');
        }
        if (totpCode) {
          const check = verifyTotpCode(mfaSecret, totpCode, { lastUsedStep: user.mfa_last_step });
          if (!check.valid) {
            security.recordLoginFailure(clientIp, username);
            security.logEvent('mfa_failed', { userId: Number(user.id), method: 'totp', ip: clientIp, status: 401 });
            await logAudit(
              { user: { id: Number(user.id), display_name: user.display_name, role: user.role, campaign_id: user.campaign_id || null } },
              user.campaign_id ? Number(user.campaign_id) : null,
              {
                action: 'auth_login_failed',
                entityType: 'security',
                entityId: Number(user.id),
                summary: `Falló verificación MFA (TOTP) de @${user.username}`,
                details: `Red: ${computeIpPrefix(clientIp)}`,
                emitLive: false,
              },
            );
            return fail(res, 401, 'Código de verificación inválido.');
          }
          await store.updateUserMfaState(Number(user.id), { lastStep: check.step });
          mfaVerified = true;
        } else {
          const storedHashes = parseRecoveryHashes(user.mfa_recovery_hashes);
          const check = consumeRecoveryCode(recoveryCode, storedHashes);
          if (!check.valid) {
            security.recordLoginFailure(clientIp, username);
            security.logEvent('mfa_failed', { userId: Number(user.id), method: 'recovery_code', ip: clientIp, status: 401 });
            await logAudit(
              { user: { id: Number(user.id), display_name: user.display_name, role: user.role, campaign_id: user.campaign_id || null } },
              user.campaign_id ? Number(user.campaign_id) : null,
              {
                action: 'auth_login_failed',
                entityType: 'security',
                entityId: Number(user.id),
                summary: `Falló código de recuperación MFA de @${user.username}`,
                details: `Red: ${computeIpPrefix(clientIp)}`,
                emitLive: false,
              },
            );
            return fail(res, 401, 'Código de recuperación inválido.');
          }
          await store.updateUserMfaState(Number(user.id), { recoveryHashes: check.remainingHashes });
          security.logEvent('mfa_recovery_used', { userId: Number(user.id), remaining: check.remainingHashes.length, ip: clientIp, status: 200 });
          mfaVerified = true;
        }
      }
      security.clearLoginFailures(clientIp, username);

      const prevToken = parseCookies(req.headers.cookie)[cookieName];
      if (prevToken) {
        await store.deleteSession(tokenDigest(prevToken)).catch(() => {});
      }
      const now = Date.now();
      const uaHash = computeUaHash(req);
      const ipPrefix = computeIpPrefix(clientIp);
      const uid = Number(user.id);
      const prevMeta = lastLoginMeta.get(uid);
      if (prevMeta && (prevMeta.uaHash !== uaHash || prevMeta.ipPrefix !== ipPrefix)) {
        security.logEvent('suspicious_login_anomaly', {
          userId: uid,
          ipPrefix,
          newDevice: prevMeta.uaHash !== uaHash,
          newNetwork: prevMeta.ipPrefix !== ipPrefix,
          status: 200,
        });
      }
      setBoundedCache(lastLoginMeta, uid, { uaHash, ipPrefix, ts: now }, MAX_LOGIN_META_ENTRIES);
      const token = randomBytes(32).toString('base64url');
      const csrf = randomBytes(24).toString('base64url');
      const expiresAt = now + sessionHours * 60 * 60 * 1000;
      await store.createSession({
        tokenHash: tokenDigest(token),
        userId: uid,
        csrfToken: csrf,
        expiresAt,
        lastSeenAt: now,
        reauthAt: now,
        uaHash,
        ipPrefix,
        mfaVerified,
      });
      await logAudit(
        { user: { id: uid, display_name: user.display_name, role: user.role, campaign_id: user.campaign_id || null } },
        user.campaign_id ? Number(user.campaign_id) : null,
        {
          action: 'auth_login_success',
          entityType: 'security',
          entityId: uid,
          summary: `Inicio de sesión de @${user.username}`,
          details: `${mfaVerified ? 'Acceso verificado con MFA' : 'Acceso con credenciales'} · Red: ${ipPrefix}`,
          emitLive: false,
        },
      );
      const secure = (security.enforceHttps || isRequestHttps(req, security.trustProxy) || env.NODE_ENV === 'production') ? '; Secure' : '';
      const headers = { 'Set-Cookie': `${cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionHours * 60 * 60}${secure}` };
      return sendJson(res, 200, { user: safeUser(user), csrf }, headers);
    }

    async function resolveSessionCampaign(session) {
      if (session?.user?.campaign_id) {
        return await store.findCampaignById(Number(session.user.campaign_id));
      }
      if (session?.user?.role === 'candidate') {
        const campaigns = await store.listCampaigns();
        const key = String(session.user.display_name || '').trim().toLocaleLowerCase('es-CO');
        const matches = key
          ? campaigns.filter((c) => String(c.candidate_name || '').trim().toLocaleLowerCase('es-CO') === key)
          : [];
        if (matches.length === 1) {
          await store.attachUserToCampaign(session.user.id, Number(matches[0].id));
          return matches[0];
        }
        if (campaigns.length === 1) {
          await store.attachUserToCampaign(session.user.id, Number(campaigns[0].id));
          return campaigns[0];
        }
      }
      return await store.getCampaign();
    }

    async function resolveSystemAccountsWithCampaigns(accounts, campaigns) {
      const validCampaignIds = new Set(campaigns.map((c) => Number(c.id)));
      const soleCampaignId = campaigns.length === 1 ? Number(campaigns[0].id) : null;
      const byCandidateName = new Map();
      const ambigNames = new Set();
      for (const c of campaigns) {
        const key = String(c.candidate_name || '').trim().toLocaleLowerCase('es-CO');
        if (!key) continue;
        if (byCandidateName.has(key)) ambigNames.add(key);
        else byCandidateName.set(key, Number(c.id));
      }

      const resolved = accounts.map((a) => ({
        ...a,
        campaignId: a.role === 'global_admin'
          ? null
          : (a.campaignId && validCampaignIds.has(Number(a.campaignId)) ? Number(a.campaignId) : null),
      }));
      const byId = new Map(resolved.map((a) => [Number(a.id), a]));
      const attachUpdates = [];

      for (const acc of resolved) {
        if (acc.role === 'global_admin' || acc.campaignId) continue;
        let inferred = soleCampaignId;
        if (!inferred && acc.role === 'candidate') {
          const k = String(acc.displayName || '').trim().toLocaleLowerCase('es-CO');
          if (k && byCandidateName.has(k) && !ambigNames.has(k)) inferred = byCandidateName.get(k);
        }
        if (!inferred && acc.coordinatorId) {
          const coord = byId.get(Number(acc.coordinatorId));
          if (coord?.campaignId) inferred = coord.campaignId;
        }
        if (inferred) {
          acc.campaignId = inferred;
          attachUpdates.push(store.attachUserToCampaign(acc.id, inferred));
        }
      }
      if (attachUpdates.length) await Promise.all(attachUpdates);
      return resolved;
    }

    async function computeStableStatePayload(session) {
      const role = session.user.role;
      const campaign = role === 'global_admin' ? null : await resolveSessionCampaign(session);
      const payload = {
        user: safeUser(session.user),
        campaign,
        needsCampaign: Boolean(role === 'candidate' && !campaign),
      };
      if (role === 'global_admin') {
        const [candidate, rawAccounts, counts, apiCfg, apiUsage, campaigns] = await Promise.all([
          store.getAccountState('candidate'),
          store.listSystemAccounts(),
          store.getTerritoryCounts(),
          store.getApiConfigRaw(),
          store.getApiUsageSummary(),
          store.listCampaigns(),
        ]);
        const accounts = await resolveSystemAccountsWithCampaigns(rawAccounts, campaigns);
        payload.campaigns = campaigns;
        payload.campaign = null;
        payload.candidate = candidate;
        payload.apiConfig = publicApiConfig(apiCfg);
        payload.apiUsage = apiUsage;
        payload.systemOverview = {
          accounts,
          counts: {
            totalUsers: accounts.length,
            activeUsers: accounts.filter((a) => !a.blocked).length,
            blockedUsers: accounts.filter((a) => a.blocked).length,
            municipalities: counts.municipalities,
            localities: counts.localities,
          },
        };
      } else if (role === 'candidate' || role === 'chief') {
        const campaignId = session.user.campaign_id ? Number(session.user.campaign_id) : (campaign?.id ? Number(campaign.id) : null);
        const [chief, allMunicipalities, allLocalities, allTeam, rawSupporters, auditLogs, pollingStations, witnessAssignments, allCampaigns] = await Promise.all([
          role === 'candidate' ? store.getAccountState('chief', campaignId) : Promise.resolve(undefined),
          getCachedRef('munis:all', () => store.listMunicipalities()),
          getCachedRef('locs:all', () => store.listLocalities()),
          getCachedRef('camps:all', () => store.listCampaigns()).then((camps) =>
            store.listTeam(camps.length > 1 && campaignId ? campaignId : null)
          ),
          campaignId ? store.listSupporters(campaignId) : Promise.resolve([]),
          store.listAuditLogs(campaignId),
          campaignId ? getCachedRef(`stations:${campaignId}`, () => store.listPollingStations(campaignId)) : Promise.resolve([]),
          campaignId ? store.listWitnessAssignments(campaignId) : Promise.resolve([]),
          getCachedRef('camps:all', () => store.listCampaigns()),
        ]);
        const strictIsolation = allCampaigns.length > 1;
        let municipalities = allMunicipalities;
        let localities = allLocalities;
        let scopedStations = pollingStations;
        if (campaign?.scope_type === 'municipality' && campaign.municipality) {
          const targetName = campaign.municipality.trim().toLocaleLowerCase('es-CO');
          municipalities = allMunicipalities.filter((m) => m.name.trim().toLocaleLowerCase('es-CO') === targetName);
          const allowedMuniIds = new Set(municipalities.map((m) => m.id));
          localities = allLocalities.filter((l) => allowedMuniIds.has(l.municipalityId));
          scopedStations = pollingStations.filter((st) => allowedMuniIds.has(Number(st.municipalityId)));
        }
        if (role === 'candidate') payload.chief = chief;
        payload.territories = { municipalities, localities };
        payload.pollingStations = scopedStations;
        payload.witnessAssignments = witnessAssignments;
        payload.team = campaignId
          ? allTeam.filter((m) => (m.campaignId ? Number(m.campaignId) === campaignId : !strictIsolation))
          : allTeam;
        payload.supporters = rawSupporters;
        payload.supportersSummary = summarizeSupporters(rawSupporters);
        payload.auditLogs = auditLogs;
      } else if (role === 'coordinator') {
        const campaignId = session.user.campaign_id ? Number(session.user.campaign_id) : (campaign?.id ? Number(campaign.id) : null);
        const [assignedMunis, leaders, allMunicipalities, allLocalities, pollingStations, allWitnessAssignments] = await Promise.all([
          store.getCoordinatorMunicipalities(Number(session.user.id)),
          store.listCoordinatorLeaders(Number(session.user.id)),
          getCachedRef('munis:all', () => store.listMunicipalities()),
          getCachedRef('locs:all', () => store.listLocalities()),
          campaignId ? getCachedRef(`stations:${campaignId}`, () => store.listPollingStations(campaignId)) : Promise.resolve([]),
          campaignId ? store.listWitnessAssignments(campaignId) : Promise.resolve([]),
        ]);
        const assignedMuniIds = new Set(assignedMunis.map((m) => Number(m.id)));
        const localities = allLocalities.filter((l) => assignedMuniIds.has(Number(l.municipalityId)));
        const supervisedLeaderIds = leaders.map((l) => Number(l.id));
        const scopedSupporters = campaignId
          ? await store.listSupporters(campaignId, {
              registeredByUserId: Number(session.user.id),
              assignedLeaderIds: supervisedLeaderIds,
            })
          : [];
        let campMunis = allMunicipalities;
        let campLocs = allLocalities;
        if (campaign?.scope_type === 'municipality' && campaign.municipality) {
          const targetName = campaign.municipality.trim().toLocaleLowerCase('es-CO');
          campMunis = allMunicipalities.filter((m) => m.name.trim().toLocaleLowerCase('es-CO') === targetName);
          const allowedMuniIds = new Set(campMunis.map((m) => m.id));
          campLocs = allLocalities.filter((l) => allowedMuniIds.has(l.municipalityId));
        }
        payload.assignedMunicipality = assignedMunis[0] || null;
        payload.assignedMunicipalities = assignedMunis;
        payload.localities = localities;
        payload.leaders = leaders;
        payload.territories = { municipalities: campMunis, localities: campLocs };
        payload.pollingStations = pollingStations.filter((st) => assignedMuniIds.has(Number(st.municipalityId)));
        payload.witnessAssignments = allWitnessAssignments.filter((w) => assignedMuniIds.has(Number(w.municipalityId)));
        payload.supporters = scopedSupporters;
        payload.supportersSummary = summarizeSupporters(scopedSupporters);
      } else if (role === 'leader') {
        const campaignId = session.user.campaign_id ? Number(session.user.campaign_id) : (campaign?.id ? Number(campaign.id) : null);
        const [supervisor, assignedLocalities, allMunicipalities, allLocalities, scopedSupporters, pollingStations] = await Promise.all([
          session.user.coordinator_id ? getCachedRef(`sup:${Number(session.user.coordinator_id)}`, () => store.getSupervisorSummary(Number(session.user.coordinator_id))) : Promise.resolve(null),
          store.getLeaderLocalities(Number(session.user.id)),
          getCachedRef('munis:all', () => store.listMunicipalities()),
          getCachedRef('locs:all', () => store.listLocalities()),
          campaignId ? store.listSupporters(campaignId, { assignedLeaderId: Number(session.user.id) }) : Promise.resolve([]),
          campaignId ? getCachedRef(`stations:${campaignId}`, () => store.listPollingStations(campaignId)) : Promise.resolve([]),
        ]);
        let campMunis = allMunicipalities;
        let campLocs = allLocalities;
        let scopedStations = pollingStations;
        if (campaign?.scope_type === 'municipality' && campaign.municipality) {
          const targetName = campaign.municipality.trim().toLocaleLowerCase('es-CO');
          campMunis = allMunicipalities.filter((m) => m.name.trim().toLocaleLowerCase('es-CO') === targetName);
          const allowedMuniIds = new Set(campMunis.map((m) => m.id));
          campLocs = allLocalities.filter((l) => allowedMuniIds.has(l.municipalityId));
          scopedStations = pollingStations.filter((st) => allowedMuniIds.has(Number(st.municipalityId)));
        }
        payload.supervisor = supervisor;
        payload.assignedLocalities = assignedLocalities;
        payload.territories = { municipalities: campMunis, localities: campLocs };
        payload.pollingStations = scopedStations;
        payload.supporters = scopedSupporters;
        payload.supportersSummary = summarizeSupporters(scopedSupporters);
      } else if (role === 'witness') {
        const campaignId = session.user.campaign_id ? Number(session.user.campaign_id) : (campaign?.id ? Number(campaign.id) : null);
        const assignment = await store.getWitnessAssignment(Number(session.user.id));
        const scopedSupporters = campaignId && assignment && assignment.active && assignment.attendanceStatus !== 'absent'
          ? await store.listSupporters(campaignId, {
              status: 'verified',
              municipalityId: Number(assignment.municipalityId),
              pollingPlace: String(assignment.pollingPlace || '').trim(),
              pollingTable: String(assignment.pollingTable || '').trim(),
            })
          : [];
        payload.witnessAssignment = assignment;
        payload.supporters = scopedSupporters;
        payload.supportersSummary = summarizeSupporters(scopedSupporters);
      }
      payload.syncSignature = computeSyncSignature(payload);
      return payload;
    }

    async function buildStatePayload(session) {
      const now = Date.now();
      const sessionMeta = {
        idleTimeoutMs: sessionIdleMs,
        idleRemainingMs: session.idleRemainingMs,
        expiresAt: Number(session.user.expires_at),
      };
      if (session.user.must_change_password) {
        const mustChangePayload = {
          user: safeUser(session.user),
          csrf: session.csrf,
          campaign: null,
          needsCampaign: false,
          serverTs: now,
          sessionMeta,
        };
        mustChangePayload.syncSignature = computeSyncSignature(mustChangePayload);
        return mustChangePayload;
      }
      const cacheCid = Number(session.user.campaign_id || 0);
      const cacheKey = `${Number(session.user.id)}:${session.user.role}:${cacheCid}`;
      if (stateCacheTtlMs > 0) {
        const cached = statePayloadCache.get(cacheKey);
        if (cached && cached.expiresAt > now) {
          return {
            ...cached.stable,
            csrf: session.csrf,
            serverTs: now,
            sessionMeta,
          };
        }
        const pending = statePayloadInFlight.get(cacheKey);
        if (pending) {
          const stable = await pending;
          return {
            ...stable,
            csrf: session.csrf,
            serverTs: Date.now(),
            sessionMeta,
          };
        }
      }
      const genAtStart = stateCacheGeneration;
      const campGenAtStart = cacheCid > 0 ? (stateCacheGenByCampaign.get(cacheCid) || 0) : 0;
      const userGenAtStart = stateCacheGenByUser.get(Number(session.user.id)) || 0;
      const promise = computeStableStatePayload(session);
      if (stateCacheTtlMs > 0) {
        statePayloadInFlight.set(cacheKey, promise);
      }
      let stable;
      try {
        stable = await promise;
        const campGenNow = cacheCid > 0 ? (stateCacheGenByCampaign.get(cacheCid) || 0) : 0;
        const userGenNow = stateCacheGenByUser.get(Number(session.user.id)) || 0;
        if (stateCacheTtlMs > 0 && genAtStart === stateCacheGeneration && campGenAtStart === campGenNow && userGenAtStart === userGenNow) {
          setBoundedCache(statePayloadCache, cacheKey, {
            stable,
            expiresAt: Date.now() + stateCacheTtlMs,
          }, MAX_STATE_CACHE_ENTRIES);
        }
      } finally {
        if (statePayloadInFlight.get(cacheKey) === promise) {
          statePayloadInFlight.delete(cacheKey);
        }
      }
      return {
        ...stable,
        csrf: session.csrf,
        serverTs: Date.now(),
        sessionMeta,
      };
    }

    if (route === 'GET /api/state') {
      const session = await getSession(req, { touchActivity: !isBackgroundSyncRequest(req, url) });
      if (!session) {
        return sendJson(res, 200, { user: null, csrf: null, campaign: null });
      }
      const payload = await buildStatePayload(session);
      return sendJson(res, 200, payload);
    }

    if (route === 'GET /api/session/check') {
      const session = await requireSession(req, res, null, true, { touchActivity: false });
      if (!session) return;
      const since = validateSyncSince(url.searchParams.get('since'));
      if (since === null) return fail(res, 400, 'Parámetro de sincronización no válido.');
      const payload = await buildStatePayload(session);
      const changed = !since || since !== payload.syncSignature;
      return sendJson(res, 200, {
        ok: true,
        valid: true,
        dbConnected: true,
        idleTimeoutMs: sessionIdleMs,
        idleRemainingMs: session.idleRemainingMs,
        expiresAt: Number(session.user.expires_at),
        serverTs: payload.serverTs,
        syncSignature: payload.syncSignature,
        changed,
        ...(changed ? { state: payload } : {}),
      });
    }

    if (route === 'POST /api/session/activity') {
      const session = await requireSession(req, res, null, true, { touchActivity: false });
      if (!session) return;
      const now = Date.now();
      if (typeof store.touchSession === 'function') {
        await store.touchSession(tokenDigest(session.token), { lastSeenAt: now });
      }
      return sendJson(res, 200, {
        ok: true,
        lastSeenAt: now,
        idleTimeoutMs: sessionIdleMs,
        idleRemainingMs: sessionIdleMs > 0 ? sessionIdleMs : null,
      });
    }

    if (route === 'POST /api/logout') {
      const session = await requireSession(req, res, null, true);
      if (!session) return;
      await store.deleteSession(tokenDigest(session.token));
      await logAudit(session, Number(session.user.campaign_id || 0) || null, {
        action: 'auth_logout',
        entityType: 'security',
        entityId: Number(session.user.id),
        summary: `Cierre de sesión de @${session.user.username}`,
        emitLive: false,
      });
      const secure = (security.enforceHttps || isRequestHttps(req, security.trustProxy) || env.NODE_ENV === 'production') ? '; Secure' : '';
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
    }

    if (route === 'POST /api/logout-all') {
      const session = await requireSession(req, res, null, true);
      if (!session) return;
      const uid = Number(session.user.id);
      await store.deleteUserSessions(uid);
      disconnectUserSse(uid);
      security.logEvent('sessions_revoked_self', { userId: uid, ip: security.getClientIp(req), status: 200 });
      await logAudit(session, Number(session.user.campaign_id || 0) || null, {
        action: 'auth_logout_all',
        entityType: 'security',
        entityId: uid,
        summary: `Cerró todas las sesiones de @${session.user.username}`,
        emitLive: false,
      });
      const secure = (security.enforceHttps || isRequestHttps(req, security.trustProxy) || env.NODE_ENV === 'production') ? '; Secure' : '';
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
    }

    if (route === 'POST /api/auth/reauthenticate') {
      const session = await requireSession(req, res, null, true);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkPasswordOpRateLimit(Number(session.user.id), security.getClientIp(req)), 'password_op_rate_limit', 'Demasiados intentos de verificación de contraseña.')) return;
      const body = await readCheckedJson(req);
      const currentOk = await verifyPasswordAsync(String(body.currentPassword || ''), session.user.password_hash);
      if (!currentOk) {
        security.logEvent('reauth_failed', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 401 });
        return fail(res, 401, 'La contraseña actual es incorrecta.');
      }
      let mfaVerified = session.mfaVerified;
      if (session.user.mfa_enabled) {
        const mfaSecret = decryptSecret(session.user.mfa_secret_enc, encryptionKey, legacyEncryptionKey);
        const check = mfaSecret ? verifyTotpCode(mfaSecret, body.totpCode, { lastUsedStep: session.user.mfa_last_step }) : { valid: false, step: null };
        if (!check.valid) {
          security.logEvent('reauth_mfa_failed', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 401 });
          return fail(res, 401, 'Código de verificación inválido.');
        }
        await store.updateUserMfaState(Number(session.user.id), { lastStep: check.step });
        mfaVerified = true;
      }
      const now = Date.now();
      const nextToken = randomBytes(32).toString('base64url');
      const nextTokenHash = tokenDigest(nextToken);
      const csrf = randomBytes(24).toString('base64url');
      const expiresAt = now + sessionHours * 60 * 60 * 1000;
      await store.createSession({
        tokenHash: nextTokenHash,
        userId: Number(session.user.id),
        csrfToken: csrf,
        expiresAt,
        lastSeenAt: now,
        reauthAt: now,
        uaHash: computeUaHash(req),
        ipPrefix: computeIpPrefix(security.getClientIp(req)),
        mfaVerified,
      });
      await store.deleteSession(tokenDigest(session.token));
      security.logEvent('reauth_success', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 200 });
      const secure = (security.enforceHttps || isRequestHttps(req, security.trustProxy) || env.NODE_ENV === 'production') ? '; Secure' : '';
      const headers = { 'Set-Cookie': `${cookieName}=${encodeURIComponent(nextToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionHours * 60 * 60}${secure}` };
      return sendJson(res, 200, { ok: true, csrf, reauthAt: now }, headers);
    }

    if (route === 'POST /api/mfa/setup') {
      const session = await requireSession(req, res, null, false);
      if (!session) return;
      if (session.user.mfa_enabled) {
        return fail(res, 409, 'La autenticación multifactor ya está activa en esta cuenta.');
      }
      const secret = generateTotpSecret(20);
      const secretEnc = encryptSecret(secret, encryptionKey);
      await store.setUserMfaPending(Number(session.user.id), secretEnc);
      security.logEvent('mfa_setup_started', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 200 });
      return sendJson(res, 200, {
        ok: true,
        secret,
        otpauthUri: buildOtpAuthUri({ secret, username: session.user.username }),
      });
    }

    if (route === 'POST /api/mfa/enable') {
      const session = await requireSession(req, res, null, false);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkPasswordOpRateLimit(Number(session.user.id), security.getClientIp(req)), 'mfa_rate_limit', 'Demasiados intentos de verificación MFA.')) return;
      if (session.user.mfa_enabled) {
        return fail(res, 409, 'La autenticación multifactor ya está activa.');
      }
      const body = await readCheckedJson(req);
      const pendingSecret = decryptSecret(session.user.mfa_secret_enc, encryptionKey, legacyEncryptionKey);
      if (!pendingSecret) {
        return fail(res, 400, 'Inicia primero la configuración MFA en /api/mfa/setup.');
      }
      const check = verifyTotpCode(pendingSecret, body.totpCode);
      if (!check.valid) {
        security.logEvent('mfa_enable_failed', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 400 });
        return fail(res, 400, 'Código TOTP inválido. Verifica la hora de tu dispositivo e inténtalo de nuevo.');
      }
      const { plainCodes, hashedCodes } = generateRecoveryCodes(8);
      await store.enableUserMfa(Number(session.user.id), {
        secretEnc: encryptSecret(pendingSecret, encryptionKey),
        recoveryHashes: hashedCodes,
        lastStep: check.step,
      });
      const now = Date.now();
      const nextToken = randomBytes(32).toString('base64url');
      const nextTokenHash = tokenDigest(nextToken);
      const csrf = randomBytes(24).toString('base64url');
      const expiresAt = now + sessionHours * 60 * 60 * 1000;
      await store.createSession({
        tokenHash: nextTokenHash,
        userId: Number(session.user.id),
        csrfToken: csrf,
        expiresAt,
        lastSeenAt: now,
        reauthAt: now,
        uaHash: computeUaHash(req),
        ipPrefix: computeIpPrefix(security.getClientIp(req)),
        mfaVerified: true,
      });
      await store.deleteUserSessions(Number(session.user.id), nextTokenHash);
      await logAudit(session, Number(session.user.campaign_id || 0) || null, {
        action: 'mfa_enabled',
        entityType: 'security',
        entityId: Number(session.user.id),
        summary: `Activó autenticación multifactor (TOTP) en @${session.user.username}`,
      });
      security.logEvent('mfa_enabled', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 200 });
      const secure = (security.enforceHttps || isRequestHttps(req, security.trustProxy) || env.NODE_ENV === 'production') ? '; Secure' : '';
      const headers = { 'Set-Cookie': `${cookieName}=${encodeURIComponent(nextToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionHours * 60 * 60}${secure}` };
      return sendJson(res, 200, { ok: true, csrf, recoveryCodes: plainCodes }, headers);
    }

    if (route === 'POST /api/mfa/disable') {
      const session = await requireSession(req, res, null, false);
      if (!session) return;
      if (!requireRecentReauth(req, res, session)) return;
      if (!enforceOpRateLimit(res, req, session, security.checkPasswordOpRateLimit(Number(session.user.id), security.getClientIp(req)), 'mfa_rate_limit', 'Demasiados intentos de verificación MFA.')) return;
      if (!session.user.mfa_enabled) {
        return fail(res, 400, 'La autenticación multifactor no está activa en esta cuenta.');
      }
      const body = await readCheckedJson(req);
      const currentOk = await verifyPasswordAsync(String(body.currentPassword || ''), session.user.password_hash);
      if (!currentOk) {
        security.logEvent('mfa_disable_failed', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 401 });
        return fail(res, 401, 'La contraseña actual es incorrecta.');
      }
      const secret = decryptSecret(session.user.mfa_secret_enc, encryptionKey, legacyEncryptionKey);
      const check = secret ? verifyTotpCode(secret, body.totpCode, { lastUsedStep: session.user.mfa_last_step }) : { valid: false, step: null };
      if (!check.valid) {
        security.logEvent('mfa_disable_failed', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 401 });
        return fail(res, 401, 'Código TOTP inválido.');
      }
      await store.disableUserMfa(Number(session.user.id));
      await logAudit(session, Number(session.user.campaign_id || 0) || null, {
        action: 'mfa_disabled',
        entityType: 'security',
        entityId: Number(session.user.id),
        summary: `Desactivó autenticación multifactor (TOTP) en @${session.user.username}`,
      });
      security.logEvent('mfa_disabled', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 200 });
      return sendJson(res, 200, { ok: true });
    }

    if (route === 'GET /api/admin/security-events') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit !== null && rawLimit !== ''
        ? parseBoundedInt(rawLimit, { min: 1, max: 200 })
        : 50;
      if (limit === null) return fail(res, 400, 'El límite debe estar entre 1 y 200.');
      return sendJson(res, 200, { ok: true, ...security.getSecuritySummary({ limit }) });
    }

    if (route === 'GET /api/admin/audit') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      const rawCampaignId = url.searchParams.get('campaignId');
      let campaignId = null;
      if (rawCampaignId !== null && rawCampaignId !== '') {
        campaignId = toPositiveInt(rawCampaignId);
        if (!campaignId) return fail(res, 400, 'Identificador de campaña no válido.');
      }
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit !== null && rawLimit !== ''
        ? parseBoundedInt(rawLimit, { min: 1, max: 500 })
        : 200;
      if (limit === null) return fail(res, 400, 'El límite debe estar entre 1 y 500.');
      const logs = await store.listAuditLogs(campaignId, { limit });
      security.logEvent('sensitive_audit_read', { userId: Number(session.user.id), role: session.user.role, campaignId, status: 200 });
      return sendJson(res, 200, { ok: true, logs });
    }

    if (route === 'POST /api/change-password') {
      const session = await getSession(req);
      if (!session) return fail(res, 401, 'Inicia sesión para continuar.');
      if (!enforceOpRateLimit(res, req, session, security.checkPasswordOpRateLimit(Number(session.user.id), security.getClientIp(req)), 'password_op_rate_limit', 'Demasiados cambios de contraseña.')) return;
      const body = await readCheckedJson(req);
      if (body.csrf !== session.csrf && req.headers['x-csrf-token'] !== session.csrf) return fail(res, 403, 'Actualiza la página e inténtalo de nuevo.');
      if (!session.user.must_change_password) {
        const currentOk = await verifyPasswordAsync(String(body.currentPassword || ''), session.user.password_hash);
        if (!currentOk) {
          security.logEvent('password_change_denied', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 401 });
          return fail(res, 401, 'La contraseña actual es incorrecta.');
        }
      }
      if (!validatePassword(body.password)) return fail(res, 400, 'Usa una contraseña de al menos 12 caracteres sin caracteres de control.');
      if (body.password !== body.confirmPassword) return fail(res, 400, 'Las contraseñas no coinciden.');
      const nextToken = randomBytes(32).toString('base64url');
      const nextTokenHash = tokenDigest(nextToken);
      const csrf = randomBytes(24).toString('base64url');
      const expiresAt = Date.now() + sessionHours * 60 * 60 * 1000;
      await store.updateUserPassword(Number(session.user.id), await makePasswordHashAsync(body.password), false);
      const now = Date.now();
      await store.createSession({
        tokenHash: nextTokenHash,
        userId: Number(session.user.id),
        csrfToken: csrf,
        expiresAt,
        lastSeenAt: now,
        reauthAt: now,
        uaHash: computeUaHash(req),
        ipPrefix: computeIpPrefix(security.getClientIp(req)),
        mfaVerified: session.mfaVerified,
      });
      await store.deleteUserSessions(Number(session.user.id), nextTokenHash);
      security.logEvent('password_changed', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 200 });
      await logAudit(session, Number(session.user.campaign_id || 0) || null, {
        action: 'password_changed',
        entityType: 'security',
        entityId: Number(session.user.id),
        summary: `Actualizó la contraseña de @${session.user.username}`,
      });
      const secure = (security.enforceHttps || isRequestHttps(req, security.trustProxy) || env.NODE_ENV === 'production') ? '; Secure' : '';
      const headers = { 'Set-Cookie': `${cookieName}=${encodeURIComponent(nextToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionHours * 60 * 60}${secure}` };
      return sendJson(res, 200, { ok: true, csrf }, headers);
    }

    if (route === 'POST /api/admin/candidate') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      if (await store.getAccountState('candidate')) return fail(res, 409, 'Ya existe la única cuenta de candidato.');
      const body = await readCheckedJson(req);
      const displayName = validatePersonName(body.displayName);
      const username = validateUsername(body.username);
      const password = body.temporaryPassword;
      if (!displayName) return fail(res, 400, 'Escribe el nombre del candidato.');
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');
      if (!validatePassword(password)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      try {
        await store.createUser({
          displayName,
          username,
          role: 'candidate',
          passwordHash: await makePasswordHashAsync(password),
          mustChangePassword: true,
        });
        const candidate = await store.getAccountState('candidate');
        await logAudit(session, null, {
          action: 'candidate_created',
          entityType: 'team',
          entityId: candidate?.id ? Number(candidate.id) : null,
          summary: `Creó la cuenta de candidato ${displayName}`,
          details: `Usuario: @${username}`,
          emitLive: false,
        });
        emitLiveUpdate({ topic: 'accounts', notifyAdmin: true });
        return sendJson(res, 201, { ok: true, candidate });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, 'Ese usuario ya está en uso.');
        throw error;
      }
    }

    if (route === 'POST /api/admin/candidate/block') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      if ((await store.listCampaigns()).length > 1) return fail(res, 409, 'Usa /api/admin/users/:id/block cuando hay múltiples campañas.');
      if (!(await store.getAccountState('candidate'))) return fail(res, 404, 'Todavía no hay una cuenta de candidato.');
      const body = await readCheckedJson(req);
      const candidate = await store.setRoleBlocked('candidate', Boolean(body.blocked), {
        name: session.user.display_name,
        role: session.user.role,
        username: session.user.username,
      });
      await logAudit(session, null, {
        action: body.blocked ? 'candidate_blocked' : 'candidate_unblocked',
        entityType: 'team',
        entityId: candidate?.id ? Number(candidate.id) : null,
        summary: body.blocked ? `Suspendió la cuenta de candidato ${candidate?.displayName || ''}`.trim() : `Reactivó la cuenta de candidato ${candidate?.displayName || ''}`.trim(),
        emitLive: false,
      });
      emitLiveUpdate({ topic: 'accounts', notifyAdmin: true });
      return sendJson(res, 200, { ok: true, candidate });
    }

    if (route === 'POST /api/admin/candidate/reset-password') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkPasswordOpRateLimit(Number(session.user.id), security.getClientIp(req)), 'password_op_rate_limit', 'Demasiados restablecimientos de contraseña.')) return;
      if ((await store.listCampaigns()).length > 1) return fail(res, 409, 'Usa /api/admin/users/:id/reset-password cuando hay múltiples campañas.');
      const body = await readCheckedJson(req);
      if (!(await store.getAccountState('candidate'))) return fail(res, 404, 'Todavía no hay una cuenta de candidato.');
      if (!validatePassword(body.temporaryPassword)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      const candidate = await store.resetRolePassword('candidate', await makePasswordHashAsync(body.temporaryPassword));
      await logAudit(session, null, {
        action: 'candidate_password_reset',
        entityType: 'security',
        entityId: candidate?.id ? Number(candidate.id) : null,
        summary: `Restableció contraseña temporal de candidato ${candidate?.displayName || ''}`.trim(),
        emitLive: false,
      });
      emitLiveUpdate({ topic: 'accounts', notifyAdmin: true });
      return sendJson(res, 200, { ok: true, candidate });
    }

    // Configuración y prueba de API electoral (admin global)
    if (route === 'PUT /api/admin/api-config') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      if (!requireRecentReauth(req, res, session)) return;
      const body = await readCheckedJson(req);
      const baseUrl = validateApiUrl(body.baseUrl, allowPrivateApiUrls);
      if (!baseUrl) {
        return fail(res, 400, 'Ingresa una URL pública válida (http:// o https://). No se permiten direcciones internas o locales.');
      }
      const httpMethod = String(body.httpMethod || 'GET').toUpperCase();
      if (!API_METHODS.has(httpMethod)) return fail(res, 400, 'El método debe ser GET o POST.');
      const docParam = validateParamKey(body.docParam, 'documento');
      if (!docParam) return fail(res, 400, 'El parámetro de documento debe tener entre 1 y 50 caracteres alfanuméricos.');
      const authType = String(body.authType || 'none');
      if (!API_AUTH_TYPES.has(authType)) return fail(res, 400, 'Tipo de autenticación no válido.');
      let authHeader = null;
      if (authType === 'header') {
        authHeader = validateHeaderName(body.authHeader);
        if (!authHeader) return fail(res, 400, 'Indica el nombre del header de autenticación (ej. X-API-Key).');
      }
      const authToken = typeof body.authToken === 'string' ? body.authToken.trim() : '';
      const clearToken = Boolean(body.clearToken);
      const existing = await store.getApiConfigRaw();
      if (authType !== 'none' && !authToken && (clearToken || !existing?.auth_token)) {
        return fail(res, 400, 'Ingresa la clave o token de autenticación.');
      }
      const timeoutNum = Number(body.timeoutMs ?? 6000);
      if (!Number.isInteger(timeoutNum) || timeoutNum < 1000 || timeoutNum > 15000) {
        return fail(res, 400, 'El tiempo de espera debe estar entre 1000 y 15000 ms.');
      }

      const saved = await store.saveApiConfig({
        baseUrl,
        httpMethod,
        docParam,
        authType,
        authHeader,
        authToken: authToken ? encryptSecret(authToken, encryptionKey) : '',
        clearToken,
        timeoutMs: timeoutNum,
      });
      lookupCache.clear();
      await logAudit(session, null, {
        action: 'admin_api_config_updated',
        entityType: 'security',
        summary: 'Actualizó la configuración de la API electoral',
        details: `${httpMethod} ${baseUrl} (auth: ${authType}, timeout: ${timeoutNum}ms)`,
        emitLive: false,
      });
      emitLiveUpdate({ topic: 'api', notifyAdmin: true });
      return sendJson(res, 200, { ok: true, apiConfig: publicApiConfig(saved) });
    }

    if (route === 'POST /api/admin/api-config/test') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      const cfg = await store.getApiConfigRaw();
      if (!cfg) return fail(res, 400, 'Guarda primero la configuración de la API antes de probarla.');
      const body = await readCheckedJson(req);
      const testDocument = String(body.testDocument || '1000000000').trim();
      if (!/^[a-zA-Z0-9.-]{3,30}$/.test(testDocument)) {
        return fail(res, 400, 'Ingresa un documento de prueba válido (3–30 caracteres).');
      }
      const result = await probeElectoralApi(cfg, testDocument, fetchImpl, {
        encryptionKey,
        legacyEncryptionKey,
        allowPrivate: allowPrivateApiUrls,
        lookupFn: activeDnsLookup,
      });
      const updated = await store.saveApiTestResult(result);
      emitLiveUpdate({ topic: 'api', notifyAdmin: true });
      return sendJson(res, 200, {
        ok: result.status === 'ok',
        result,
        apiConfig: publicApiConfig(updated),
      });
    }

    function parseCampaignBody(body, requireCandidateInfo = false) {
      const name = validateName(body?.name);
      const department = validateName(body?.department);
      const rawMunicipality = body?.municipality ? validateName(body.municipality) : null;
      const scopeType = body?.scopeType || (rawMunicipality ? 'municipality' : 'department');
      const municipality = scopeType === 'municipality' ? rawMunicipality : null;
      const candidateName = body?.candidateName ? validatePersonName(body.candidateName) : null;
      const candidateDocument = body?.candidateDocument !== undefined && body?.candidateDocument !== '' && body?.candidateDocument !== null
        ? validateDocumentText(body.candidateDocument)
        : null;
      const candidatePhone = body?.candidatePhone !== undefined && body?.candidatePhone !== '' && body?.candidatePhone !== null
        ? validatePhone(body.candidatePhone)
        : null;
      if (!name || !department || !['department', 'municipality'].includes(scopeType) || (scopeType === 'municipality' && !municipality)) {
        return null;
      }
      if (requireCandidateInfo && (!candidateName || !candidateDocument || !candidatePhone)) {
        return null;
      }
      return { name, candidateName, candidateDocument, candidatePhone, scopeType, department, municipality };
    }

    async function buildUniqueUsername(displayName, docNumber = '') {
      const baseSlug = String(displayName || 'candidato')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '.')
        .replace(/^\.+|\.+$/g, '')
        .slice(0, 28) || 'candidato';
      const normalizedBase = baseSlug.length >= 3 ? baseSlug : `cand.${baseSlug}`;
      const accounts = await store.listSystemAccounts();
      const taken = new Set(accounts.map((a) => String(a.username || '').toLowerCase()));
      if (!taken.has(normalizedBase)) return normalizedBase;
      const docDigits = String(docNumber || '').replace(/[^a-zA-Z0-9]/g, '').slice(-4);
      if (docDigits) {
        const withDoc = `${normalizedBase}.${docDigits}`.slice(0, 40);
        if (!taken.has(withDoc)) return withDoc;
      }
      let n = 2;
      while (taken.has(`${normalizedBase}.${n}`.slice(0, 40))) n += 1;
      return `${normalizedBase}.${n}`.slice(0, 40);
    }

    const generateTempPassword = () => `Red-${randomBytes(5).toString('hex')}!`;

    if (route === 'POST /api/admin/campaigns') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      const campBody = await readCheckedJson(req);
      if (!enforceMutationLoop(req, res, session, campBody)) return;
      const parsed = parseCampaignBody(campBody, true);
      if (!parsed) return fail(res, 400, 'Completa nombre de campaña, candidato, documento, teléfono, departamento y municipio.');
      let campaign;
      try {
        campaign = await store.createCampaign(parsed);
      } catch (error) {
        if (error.status === 409) return fail(res, 409, error.message);
        if (/campaigns_id_check|23514|23505|UNIQUE/i.test(error.message || '')) {
          return fail(res, 409, 'Aplica las migraciones 004 y 005 en Supabase para registrar múltiples campañas.');
        }
        throw error;
      }

      let candidateAccount = null;
      let candidateNotice = null;
      const username = await buildUniqueUsername(parsed.candidateName, parsed.candidateDocument);
      const temporaryPassword = generateTempPassword();
      try {
        const createdCandidate = await store.createUser({
          displayName: parsed.candidateName,
          username,
          role: 'candidate',
          passwordHash: await makePasswordHashAsync(temporaryPassword),
          mustChangePassword: true,
          campaignId: Number(campaign.id),
        });
        candidateAccount = {
          id: createdCandidate.id,
          displayName: createdCandidate.displayName,
          username: createdCandidate.username,
          role: 'candidate',
          campaignId: Number(campaign.id),
          temporaryPassword,
        };
      } catch (error) {
        if (error.code === 'DUPLICATE') {
          candidateNotice = 'Campaña creada, pero ejecuta 005_user_campaign_relation.sql en Supabase para crear un candidato por cada campaña.';
        } else {
          throw error;
        }
      }

      const campaigns = await store.listCampaigns();
      await logAudit(session, Number(campaign.id), {
        action: 'campaign_created',
        entityType: 'campaign',
        entityId: Number(campaign.id),
        summary: `Creó la campaña "${campaign.name}"`,
        details: `${parsed.scopeType === 'municipality' ? 'Municipal' : 'Departamental'} · ${parsed.department}${parsed.municipality ? ` · ${parsed.municipality}` : ''}`,
        emitLive: false,
      });
      emitLiveUpdate({ campaignId: Number(campaign.id), topic: 'campaigns', notifyAdmin: true });
      return sendJson(res, 201, { ok: true, campaign, campaigns, candidateAccount, candidateNotice });
    }

    const adminCampUsersMatch = url.pathname.match(/^\/api\/admin\/campaigns\/(\d+)\/users$/);
    if (adminCampUsersMatch && req.method === 'POST') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      const campaignId = toPositiveInt(adminCampUsersMatch[1]);
      const campaign = campaignId && await store.findCampaignById(campaignId);
      if (!campaign) return fail(res, 404, 'No encontramos esa campaña.');
      const body = await readCheckedJson(req);
      const displayName = validatePersonName(body.displayName);
      const role = String(body.role || '');
      const allowedAdminCampRoles = new Set(['chief', 'coordinator', 'leader', 'witness']);
      if (!allowedAdminCampRoles.has(role)) return fail(res, 400, 'Selecciona un rol válido (jefe, coordinador, líder o testigo).');
      if (!displayName) return fail(res, 400, 'Escribe el nombre completo.');
      const username = body.username ? validateUsername(body.username) : await buildUniqueUsername(displayName);
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');
      const temporaryPassword = body.temporaryPassword ? String(body.temporaryPassword) : generateTempPassword();
      if (!validatePassword(temporaryPassword)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      try {
        const member = await store.createUser({
          displayName,
          username,
          role,
          passwordHash: await makePasswordHashAsync(temporaryPassword),
          mustChangePassword: true,
          campaignId,
        });
        emitLiveUpdate({ campaignId, topic: 'team', notifyAdmin: true });
        return sendJson(res, 201, { ok: true, member, temporaryPassword });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, 'Ese usuario ya existe o esta campaña ya tiene ese cargo único.');
        throw error;
      }
    }

    const adminUserBlockMatch = url.pathname.match(/^\/api\/admin\/users\/(\d+)\/block$/);
    if (adminUserBlockMatch && req.method === 'POST') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      const targetId = toPositiveInt(adminUserBlockMatch[1]);
      const target = targetId && await store.findUserById(targetId);
      if (!target || target.role === 'global_admin') return fail(res, 404, 'No encontramos esa cuenta editable.');
      const body = await readCheckedJson(req);
      const member = await store.setUserBlocked(targetId, Boolean(body.blocked), {
        name: session.user.display_name,
        role: session.user.role,
        username: session.user.username,
      });
      await logAudit(session, Number(target.campaign_id || session.user.campaign_id || 0) || null, {
        action: Boolean(body.blocked) ? 'team_blocked' : 'team_unblocked',
        entityType: 'team',
        entityId: targetId,
        summary: `${Boolean(body.blocked) ? 'Suspendió' : 'Reactivó'} cuenta de ${target.display_name}`,
        details: `Usuario: @${target.username} · Rol: ${target.role}`,
      });
      return sendJson(res, 200, { ok: true, member });
    }

    const adminUserRevokeMatch = url.pathname.match(/^\/api\/admin\/users\/(\d+)\/revoke-sessions$/);
    if (adminUserRevokeMatch && req.method === 'POST') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      const targetId = toPositiveInt(adminUserRevokeMatch[1]);
      const target = targetId && await store.findUserById(targetId);
      if (!target || target.role === 'global_admin') return fail(res, 404, 'No encontramos esa cuenta editable.');
      await store.deleteUserSessions(targetId);
      disconnectUserSse(targetId);
      security.logEvent('sessions_revoked_admin', { actorUserId: Number(session.user.id), targetUserId: targetId, ip: security.getClientIp(req), status: 200 });
      await logAudit(session, Number(target.campaign_id || 0) || null, {
        action: 'sessions_revoked',
        entityType: 'team',
        entityId: targetId,
        summary: `Cerró todas las sesiones activas de ${target.display_name}`,
        details: `Usuario: @${target.username}`,
      });
      return sendJson(res, 200, { ok: true });
    }

    const adminUserResetMatch = url.pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/);
    if (adminUserResetMatch && req.method === 'POST') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkPasswordOpRateLimit(Number(session.user.id), security.getClientIp(req)), 'password_op_rate_limit', 'Demasiados restablecimientos de contraseña.')) return;
      const targetId = toPositiveInt(adminUserResetMatch[1]);
      const target = targetId && await store.findUserById(targetId);
      if (!target || target.role === 'global_admin') return fail(res, 404, 'No encontramos esa cuenta editable.');
      const body = await readCheckedJson(req);
      const temporaryPassword = body.temporaryPassword ? String(body.temporaryPassword) : generateTempPassword();
      if (!validatePassword(temporaryPassword)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      const member = await store.resetUserPassword(targetId, await makePasswordHashAsync(temporaryPassword));
      await logAudit(session, Number(target.campaign_id || session.user.campaign_id || 0) || null, {
        action: 'team_password_reset',
        entityType: 'team',
        entityId: targetId,
        summary: `Restableció contraseña temporal de ${target.display_name}`,
        details: `Usuario: @${target.username}`,
      });
      return sendJson(res, 200, { ok: true, member, temporaryPassword });
    }

    const adminCampaignMatch = url.pathname.match(/^\/api\/admin\/campaigns\/(\d+)$/);
    if (adminCampaignMatch && req.method === 'PATCH') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      const id = toPositiveInt(adminCampaignMatch[1]);
      if (!id) return fail(res, 400, 'Identificador de campaña no válido.');
      const parsed = parseCampaignBody(await readCheckedJson(req), true);
      if (!parsed) return fail(res, 400, 'Completa nombre de campaña, candidato, documento, teléfono, departamento y municipio.');
      const campaign = await store.updateCampaign(id, parsed);
      if (!campaign) return fail(res, 404, 'No encontramos esa campaña.');
      const campaigns = await store.listCampaigns();
      await logAudit(session, id, {
        action: 'campaign_updated',
        entityType: 'campaign',
        entityId: id,
        summary: `Actualizó la campaña "${campaign.name}"`,
        details: `${parsed.scopeType === 'municipality' ? 'Municipal' : 'Departamental'} · ${parsed.department}${parsed.municipality ? ` · ${parsed.municipality}` : ''}`,
        emitLive: false,
      });
      emitLiveUpdate({ campaignId: id, topic: 'campaigns', notifyAdmin: true });
      return sendJson(res, 200, { ok: true, campaign, campaigns });
    }

    if (adminCampaignMatch && req.method === 'DELETE') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      if (!requireRecentReauth(req, res, session)) return;
      const id = toPositiveInt(adminCampaignMatch[1]);
      if (!id) return fail(res, 400, 'Identificador de campaña no válido.');
      const existingCamp = await store.findCampaignById(id);
      const deleted = await store.deleteCampaign(id);
      if (!deleted) return fail(res, 404, 'No encontramos esa campaña.');
      const campaigns = await store.listCampaigns();
      await logAudit(session, null, {
        action: 'campaign_deleted',
        entityType: 'campaign',
        entityId: id,
        summary: `Eliminó la campaña "${existingCamp?.name || `#${id}`}"`,
        emitLive: false,
      });
      emitLiveUpdate({ campaignId: id, topic: 'campaigns', notifyAdmin: true });
      return sendJson(res, 200, { ok: true, campaigns });
    }

    const adminCampaignSuspendMatch = url.pathname.match(/^\/api\/admin\/campaigns\/(\d+)\/suspend$/);
    if (adminCampaignSuspendMatch && req.method === 'POST') {
      const session = await requireSession(req, res, ['global_admin']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      const id = toPositiveInt(adminCampaignSuspendMatch[1]);
      if (!id) return fail(res, 400, 'Identificador de campaña no válido.');
      const body = await readCheckedJson(req);
      try {
        const campaign = await store.setCampaignSuspended(id, Boolean(body.suspended), {
          name: session.user.display_name,
          role: session.user.role,
        });
        if (!campaign) return fail(res, 404, 'No encontramos esa campaña.');
        const campaigns = await store.listCampaigns();
        await logAudit(session, id, {
          action: body.suspended ? 'campaign_suspended' : 'campaign_reactivated',
          entityType: 'campaign',
          entityId: id,
          summary: body.suspended ? `Suspendió la campaña "${campaign.name}"` : `Reactivó la campaña "${campaign.name}"`,
          emitLive: false,
        });
        emitLiveUpdate({ campaignId: id, topic: 'campaigns', notifyAdmin: true });
        return sendJson(res, 200, { ok: true, campaign, campaigns });
      } catch (error) {
        if (error.status === 409) return fail(res, 409, error.message);
        throw error;
      }
    }

    if (route === 'POST /api/campaign') {
      const session = await requireSession(req, res, ['candidate']);
      if (!session) return;
      if (await store.getCampaign()) return fail(res, 409, 'La campaña única ya está configurada.');
      const parsed = parseCampaignBody(await readCheckedJson(req));
      if (!parsed) return fail(res, 400, 'Completa el nombre de campaña y el territorio requerido.');
      const campaign = await store.createCampaign(parsed);
      await store.attachUserToCampaign(session.user.id, campaign.id);
      await logAudit(session, Number(campaign.id), {
        action: 'campaign_config_updated',
        entityType: 'campaign',
        entityId: Number(campaign.id),
        summary: `Configuró el alcance de la campaña "${campaign.name}"`,
        emitLive: false,
      });
      emitLiveUpdate({ campaignId: Number(campaign.id), topic: 'campaigns', notifyAdmin: true });
      return sendJson(res, 201, { ok: true, campaign });
    }

    function parseTeamProfile(body, existing = null) {
      let documentNumber = existing ? existing.document_number || null : null;
      if (body.documentNumber !== undefined) {
        const cleanDoc = validateDocumentText(body.documentNumber);
        if (!cleanDoc) return { error: 'Ingresa un número de documento válido (4–30 caracteres).' };
        documentNumber = cleanDoc;
      }
      let phone = existing ? existing.phone || null : null;
      if (body.phone !== undefined) {
        const cleanPhone = validatePhone(body.phone);
        if (!cleanPhone) return { error: 'Ingresa un teléfono válido (6–25 caracteres).' };
        phone = cleanPhone;
      }
      let goalTarget = existing ? Number(existing.goal_target || 0) : 0;
      if (body.goalTarget !== undefined && body.goalTarget !== '') {
        const n = parseBoundedInt(body.goalTarget, { min: 0, max: 1_000_000 });
        if (n === null) return { error: 'La meta debe ser un número entero mayor o igual a 0.' };
        goalTarget = n;
      }
      return { documentNumber, phone, goalTarget };
    }

    if (route === 'POST /api/candidate/chief') {
      const session = await requireSession(req, res, ['candidate']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones administrativas.')) return;
      const resolvedCamp = await resolveSessionCampaign(session);
      const campaignId = Number(resolvedCamp?.id || 0) || null;
      if (!campaignId) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const existingAccounts = await store.listSystemAccounts();
      const chiefExists = existingAccounts.some((a) => a.role === 'chief' && (a.campaignId === campaignId || !a.campaignId));
      if (chiefExists) return fail(res, 409, 'Ya existe la única cuenta del jefe de campaña.');
      const body = await readCheckedJson(req);
      const displayName = validatePersonName(body.displayName);
      if (!displayName) return fail(res, 400, 'Escribe el nombre del jefe de campaña.');
      const profile = parseTeamProfile(body);
      if (profile.error) return fail(res, 400, profile.error);
      const username = body.username !== undefined && String(body.username).trim() !== ''
        ? validateUsername(body.username)
        : await buildUniqueUsername(displayName, profile.documentNumber || '');
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');
      const password = body.temporaryPassword !== undefined && String(body.temporaryPassword) !== ''
        ? String(body.temporaryPassword)
        : generateTempPassword();
      if (!validatePassword(password)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      try {
        await store.createUser({
          displayName,
          username,
          role: 'chief',
          passwordHash: await makePasswordHashAsync(password),
          mustChangePassword: true,
          campaignId,
          documentNumber: profile.documentNumber,
          phone: profile.phone,
          goalTarget: profile.goalTarget,
        });
        const chief = await store.getAccountState('chief', campaignId);
        await logAudit(session, campaignId, {
          action: 'chief_created',
          entityType: 'team',
          entityId: chief?.id ? Number(chief.id) : null,
          summary: `Creó cuenta de jefe de campaña ${displayName}`,
          details: `Usuario: @${username}`,
          emitLive: false,
        });
        emitLiveUpdate({ campaignId, topic: 'team', notifyAdmin: true });
        return sendJson(res, 201, { ok: true, chief, temporaryPassword: password });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, 'Ese usuario ya está en uso.');
        throw error;
      }
    }

    // Cuentas del equipo
    if (route === 'POST /api/team') {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones de equipo.')) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      if (!session.user.campaign_id && campaign?.id) {
        await store.attachUserToCampaign(session.user.id, Number(campaign.id));
      }
      const body = await readCheckedJson(req);
      if (!enforceMutationLoop(req, res, session, body)) return;
      const displayName = validatePersonName(body.displayName);
      const role = String(body.role || '');
      if (!TEAM_ROLES.has(role)) return fail(res, 400, 'Selecciona un rol válido (coordinador, líder o testigo).');
      if (!displayName) return fail(res, 400, 'Escribe el nombre completo.');
      const profile = parseTeamProfile(body);
      if (profile.error) return fail(res, 400, profile.error);
      const username = body.username !== undefined && String(body.username).trim() !== ''
        ? validateUsername(body.username)
        : await buildUniqueUsername(displayName, profile.documentNumber || '');
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');
      const password = body.temporaryPassword !== undefined && String(body.temporaryPassword) !== ''
        ? String(body.temporaryPassword)
        : generateTempPassword();
      if (!validatePassword(password)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');

      let municipalityIds = [];
      if (role === 'coordinator') {
        if (Array.isArray(body.municipalityIds)) {
          municipalityIds = [...new Set(body.municipalityIds.map(toPositiveInt))];
          if (municipalityIds.some((id) => id === null)) return fail(res, 400, 'Uno de los municipios seleccionados no es válido.');
        } else if (body.municipalityId != null && body.municipalityId !== '') {
          const mid = toPositiveInt(body.municipalityId);
          if (!mid) return fail(res, 400, 'El municipio seleccionado no existe.');
          municipalityIds = [mid];
        }
        if (campaign.scope_type === 'municipality') {
          if (municipalityIds.length > 1) {
            return fail(res, 400, 'En campañas municipales (Alcaldía) un coordinador no puede tener varios municipios.');
          }
          if (municipalityIds.length === 0 && campaign.municipality) {
            const targetName = campaign.municipality.trim().toLocaleLowerCase('es-CO');
            const soleMuni = (await store.listMunicipalities()).find((m) => m.name.trim().toLocaleLowerCase('es-CO') === targetName);
            if (soleMuni) municipalityIds = [soleMuni.id];
          }
        }
        for (const mid of municipalityIds) {
          const muni = await store.findMunicipalityById(mid);
          if (!muni) return fail(res, 400, 'El municipio seleccionado no existe.');
          if (campaign.scope_type === 'municipality' && campaign.municipality && muni.name.trim().toLocaleLowerCase('es-CO') !== campaign.municipality.trim().toLocaleLowerCase('es-CO')) {
            return fail(res, 400, 'Solo puedes asignar el municipio de esta campaña municipal.');
          }
        }
      }
      let coordinatorId = null;
      if (role === 'leader' && body.coordinatorId != null && body.coordinatorId !== '') {
        coordinatorId = toPositiveInt(body.coordinatorId);
        const coord = coordinatorId && await store.findUserById(coordinatorId);
        if (!coord || coord.role !== 'coordinator' || !coord.campaign_id || Number(coord.campaign_id) !== Number(campaign.id)) {
          return fail(res, 400, 'El coordinador seleccionado no existe en esta campaña.');
        }
      }

      try {
        const campaignId = campaign.id ? Number(campaign.id) : null;
        const member = await store.createUser({
          displayName,
          username,
          role,
          passwordHash: await makePasswordHashAsync(password),
          mustChangePassword: true,
          municipalityId: municipalityIds[0] || null,
          municipalityIds,
          coordinatorId,
          campaignId,
          documentNumber: profile.documentNumber,
          phone: profile.phone,
          goalTarget: profile.goalTarget,
        });
        await logAudit(session, campaignId, {
          action: 'team_created',
          entityType: 'team',
          entityId: member.id,
          summary: `Creó cuenta de ${member.displayName} (${role})`,
          details: `Usuario: @${member.username} · Meta: ${profile.goalTarget}`,
        });
        return sendJson(res, 201, { ok: true, member, temporaryPassword: password });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, 'Ese usuario ya está en uso.');
        throw error;
      }
    }

    const csvCell = sanitizeSpreadsheetCell;

    const formatCsv = (headers, rows) => {
      const lines = [headers.map(csvCell).join(';')];
      for (const row of rows) lines.push(row.map(csvCell).join(';'));
      return `\uFEFF${lines.join('\r\n')}\r\n`;
    };

    const goalMatch = url.pathname.match(/^\/api\/goals\/(\d+)$/);
    if (req.method === 'PATCH' && goalMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief', 'coordinator']);
      if (!session) return;
      const targetId = toPositiveInt(goalMatch[1]);
      const target = targetId && await store.findUserById(targetId);
      if (!target) return fail(res, 404, 'No encontramos esa cuenta del equipo.');
      if (!isSameCampaign(session, target.campaign_id)) {
        security.logEvent('cross_tenant_attempt', { userId: Number(session.user.id), targetUserId: targetId, ip: security.getClientIp(req), path: url.pathname, status: 404 });
        return fail(res, 404, 'No encontramos esa cuenta en tu campaña.');
      }

      const actorRole = session.user.role;
      const canEditTarget = (actorRole === 'candidate' && ['chief', 'coordinator', 'leader'].includes(target.role))
        || (actorRole === 'chief' && ['coordinator', 'leader'].includes(target.role))
        || (actorRole === 'coordinator' && target.role === 'leader' && Number(target.coordinator_id) === Number(session.user.id));
      if (!canEditTarget) {
        return fail(res, 403, 'No tienes permiso para modificar la meta de esta cuenta.');
      }

      const body = await readCheckedJson(req);
      if (body.goalTarget === undefined || body.goalTarget === '' || body.goalTarget === null) {
        return fail(res, 400, 'Ingresa una meta numérica válida.');
      }
      const goalTarget = Number(body.goalTarget);
      if (!Number.isInteger(goalTarget) || goalTarget < 0 || goalTarget > 1000000) {
        return fail(res, 400, 'La meta debe ser un número entero entre 0 y 1.000.000.');
      }

      const member = await store.updateTeamMember(targetId, {
        displayName: target.display_name,
        username: target.username,
        coordinatorId: target.coordinator_id ? Number(target.coordinator_id) : null,
        documentNumber: target.document_number ?? null,
        phone: target.phone ?? null,
        goalTarget,
      });
      await logAudit(session, Number(target.campaign_id || session.user.campaign_id || 0) || null, {
        action: 'goal_updated',
        entityType: 'goal',
        entityId: targetId,
        summary: `Definió meta de ${target.display_name} en ${goalTarget} simpatizantes`,
        details: `Anterior: ${Number(target.goal_target || 0)} → Nueva: ${goalTarget} (@${target.username})`,
      });
      return sendJson(res, 200, { ok: true, member });
    }

    const teamMemberMatch = url.pathname.match(/^\/api\/team\/(\d+)$/);
    if (req.method === 'PATCH' && teamMemberMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones de equipo.')) return;
      const targetId = toPositiveInt(teamMemberMatch[1]);
      const target = targetId && await store.findUserById(targetId);
      const editableRoles = session.user.role === 'candidate' ? new Set(['chief', ...TEAM_ROLES]) : TEAM_ROLES;
      if (!target || !editableRoles.has(target.role) || !isSameCampaign(session, target.campaign_id)) {
        if (target && !isSameCampaign(session, target.campaign_id)) {
          security.logEvent('cross_tenant_attempt', { userId: Number(session.user.id), targetUserId: targetId, ip: security.getClientIp(req), path: url.pathname, status: 404 });
        }
        return fail(res, 404, 'No encontramos esa cuenta del equipo.');
      }
      const body = await readCheckedJson(req);
      const displayName = body.displayName !== undefined ? validatePersonName(body.displayName) : formatPersonName(target.display_name);
      const username = body.username !== undefined ? validateUsername(body.username) : target.username;
      if (!displayName) return fail(res, 400, 'Escribe un nombre válido.');
      if (!username) return fail(res, 400, 'El usuario debe tener entre 3 y 40 letras, números, puntos, guiones o guiones bajos.');
      const profile = parseTeamProfile(body, target);
      if (profile.error) return fail(res, 400, profile.error);

      let coordinatorId = target.coordinator_id ? Number(target.coordinator_id) : null;
      if (target.role === 'leader' && body.coordinatorId !== undefined) {
        if (body.coordinatorId === null || body.coordinatorId === '') {
          coordinatorId = null;
        } else {
          coordinatorId = toPositiveInt(body.coordinatorId);
          const coord = coordinatorId && await store.findUserById(coordinatorId);
          if (!coord || coord.role !== 'coordinator' || !isSameCampaign(session, coord.campaign_id)) return fail(res, 400, 'El coordinador seleccionado no existe.');
        }
      }

      try {
        const member = await store.updateTeamMember(targetId, {
          displayName,
          username,
          coordinatorId,
          documentNumber: profile.documentNumber,
          phone: profile.phone,
          goalTarget: profile.goalTarget,
        });
        await logAudit(session, Number(target.campaign_id || session.user.campaign_id || 0) || null, {
          action: 'team_updated',
          entityType: 'team',
          entityId: targetId,
          summary: `Editó ficha de ${member.displayName} (@${member.username})`,
          details: `Rol: ${member.role} · Meta: ${member.goalTarget}`,
        });
        return sendJson(res, 200, { ok: true, member });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, 'Ese usuario ya está en uso.');
        throw error;
      }
    }

    const teamBlockMatch = url.pathname.match(/^\/api\/team\/(\d+)\/block$/);
    if (req.method === 'POST' && teamBlockMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones de equipo.')) return;
      const targetId = toPositiveInt(teamBlockMatch[1]);
      const target = targetId && await store.findUserById(targetId);
      const editableRoles = session.user.role === 'candidate' ? new Set(['chief', ...TEAM_ROLES]) : TEAM_ROLES;
      if (!target || !editableRoles.has(target.role) || !isSameCampaign(session, target.campaign_id)) {
        if (target && !isSameCampaign(session, target.campaign_id)) {
          security.logEvent('cross_tenant_attempt', { userId: Number(session.user.id), targetUserId: targetId, ip: security.getClientIp(req), path: url.pathname, status: 404 });
        }
        return fail(res, 404, 'No encontramos esa cuenta del equipo.');
      }
      const body = await readCheckedJson(req);
      const member = await store.setUserBlocked(targetId, Boolean(body.blocked), {
        name: session.user.display_name,
        role: session.user.role,
        username: session.user.username,
      });
      await logAudit(session, Number(target.campaign_id || session.user.campaign_id || 0) || null, {
        action: Boolean(body.blocked) ? 'team_blocked' : 'team_unblocked',
        entityType: 'team',
        entityId: targetId,
        summary: `${Boolean(body.blocked) ? 'Suspendió' : 'Reactivó'} cuenta de ${target.display_name}`,
        details: `Usuario: @${target.username} · Rol: ${target.role}`,
      });
      return sendJson(res, 200, { ok: true, member });
    }

    const teamResetMatch = url.pathname.match(/^\/api\/team\/(\d+)\/reset-password$/);
    if (req.method === 'POST' && teamResetMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkPasswordOpRateLimit(Number(session.user.id), security.getClientIp(req)), 'password_op_rate_limit', 'Demasiados restablecimientos de contraseña.')) return;
      const targetId = toPositiveInt(teamResetMatch[1]);
      const target = targetId && await store.findUserById(targetId);
      const editableRoles = session.user.role === 'candidate' ? new Set(['chief', ...TEAM_ROLES]) : TEAM_ROLES;
      if (!target || !editableRoles.has(target.role) || !isSameCampaign(session, target.campaign_id)) {
        if (target && !isSameCampaign(session, target.campaign_id)) {
          security.logEvent('cross_tenant_attempt', { userId: Number(session.user.id), targetUserId: targetId, ip: security.getClientIp(req), path: url.pathname, status: 404 });
        }
        return fail(res, 404, 'No encontramos esa cuenta del equipo.');
      }
      const body = await readCheckedJson(req);
      const temporaryPassword = body.temporaryPassword !== undefined && String(body.temporaryPassword) !== ''
        ? String(body.temporaryPassword)
        : generateTempPassword();
      if (!validatePassword(temporaryPassword)) return fail(res, 400, 'La contraseña temporal debe tener al menos 12 caracteres.');
      const member = await store.resetUserPassword(targetId, await makePasswordHashAsync(temporaryPassword));
      await logAudit(session, Number(target.campaign_id || session.user.campaign_id || 0) || null, {
        action: 'team_password_reset',
        entityType: 'team',
        entityId: targetId,
        summary: `Restableció contraseña temporal de ${target.display_name}`,
        details: `Usuario: @${target.username}`,
      });
      return sendJson(res, 200, { ok: true, member, temporaryPassword });
    }

    if (req.method === 'DELETE' && teamMemberMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones de equipo.')) return;
      if (!requireRecentReauth(req, res, session)) return;
      const targetId = toPositiveInt(teamMemberMatch[1]);
      const target = targetId && await store.findUserById(targetId);
      const editableRoles = session.user.role === 'candidate' ? new Set(['chief', ...TEAM_ROLES]) : TEAM_ROLES;
      if (!target || !editableRoles.has(target.role) || !isSameCampaign(session, target.campaign_id)) {
        if (target && !isSameCampaign(session, target.campaign_id)) {
          security.logEvent('cross_tenant_attempt', { userId: Number(session.user.id), targetUserId: targetId, ip: security.getClientIp(req), path: url.pathname, status: 404 });
        }
        return fail(res, 404, 'No encontramos esa cuenta del equipo.');
      }
      await store.deleteTeamMember(targetId);
      await logAudit(session, Number(target.campaign_id || session.user.campaign_id || 0) || null, {
        action: 'team_deleted',
        entityType: 'team',
        entityId: targetId,
        summary: `Eliminó cuenta de ${target.display_name} (@${target.username})`,
        details: `Rol anterior: ${target.role}`,
      });
      return sendJson(res, 200, { ok: true });
    }

    // Territorios
    if (route === 'POST /api/territories/municipalities') {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones de territorio.')) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      if (campaign.scope_type === 'municipality') {
        return fail(res, 400, 'La campaña es de alcance municipal y solo cubre el municipio configurado.');
      }
      const body = await readCheckedJson(req);
      if (!enforceMutationLoop(req, res, session, body)) return;
      const name = validateName(body.name);
      if (!name) return fail(res, 400, 'Escribe el nombre del municipio.');
      try {
        const municipality = await store.createMunicipality(name);
        await logAudit(session, Number(campaign.id), {
          action: 'municipality_created',
          entityType: 'territory',
          entityId: municipality?.id ? Number(municipality.id) : null,
          summary: `Registró el municipio "${municipality.name}"`,
          emitLive: false,
        });
        emitLiveUpdate({ campaignId: Number(campaign.id), topic: 'territories', notifyAdmin: true, notifyAllCampaigns: true });
        return sendJson(res, 201, { ok: true, municipality });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, 'Ese municipio ya está registrado.');
        throw error;
      }
    }

    if (route === 'POST /api/territories/localities') {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones de territorio.')) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const body = await readCheckedJson(req);
      if (!enforceMutationLoop(req, res, session, body)) return;
      const municipalityId = toPositiveInt(body.municipalityId);
      const name = validateName(body.name);
      const kind = String(body.kind || 'barrio');
      if (!municipalityId) return fail(res, 400, 'Selecciona un municipio.');
      const muni = await store.findMunicipalityById(municipalityId);
      if (!muni) return fail(res, 404, 'El municipio seleccionado no existe.');
      if (campaign.scope_type === 'municipality' && campaign.municipality && muni.name.trim().toLocaleLowerCase('es-CO') !== campaign.municipality.trim().toLocaleLowerCase('es-CO')) {
        return fail(res, 400, 'Solo puedes registrar barrios o veredas en el municipio de la campaña.');
      }
      if (!name) return fail(res, 400, 'Escribe el nombre del barrio o vereda.');
      if (!LOCALITY_KINDS.has(kind)) return fail(res, 400, 'El tipo debe ser barrio o vereda.');
      try {
        const locality = await store.createLocality({ municipalityId, name, kind });
        await logAudit(session, Number(campaign.id), {
          action: 'locality_created',
          entityType: 'territory',
          entityId: locality?.id ? Number(locality.id) : null,
          summary: `Registró ${kind} "${locality.name}" en ${muni.name}`,
          emitLive: false,
        });
        emitLiveUpdate({ campaignId: Number(campaign.id), topic: 'territories', notifyAdmin: true, notifyAllCampaigns: true });
        return sendJson(res, 201, { ok: true, locality });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, 'Ese barrio o vereda ya existe en este municipio.');
        throw error;
      }
    }

    // Asignación de municipios a coordinadores
    const coordMuniMatch = url.pathname.match(/^\/api\/coordinators\/(\d+)\/municipality$/);
    if (req.method === 'PUT' && coordMuniMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      const coordId = toPositiveInt(coordMuniMatch[1]);
      const coord = coordId && await store.findUserById(coordId);
      if (!coord || coord.role !== 'coordinator' || !isSameCampaign(session, coord.campaign_id)) {
        if (coord && !isSameCampaign(session, coord.campaign_id)) {
          security.logEvent('cross_tenant_attempt', { userId: Number(session.user.id), targetUserId: coordId, ip: security.getClientIp(req), path: url.pathname, status: 404 });
        }
        return fail(res, 404, 'No encontramos ese coordinador.');
      }
      const campaign = coord.campaign_id
        ? await store.findCampaignById(Number(coord.campaign_id))
        : (session.user.campaign_id ? await store.findCampaignById(Number(session.user.campaign_id)) : await store.getCampaign());
      const body = await readCheckedJson(req);
      let nextIds = [];
      if (Array.isArray(body.municipalityIds)) {
        nextIds = [...new Set(body.municipalityIds.map(toPositiveInt))];
        if (nextIds.some((id) => id === null)) return fail(res, 400, 'Uno de los municipios seleccionados no es válido.');
      } else if (body.municipalityId !== null && body.municipalityId !== '' && body.municipalityId !== undefined) {
        const mid = toPositiveInt(body.municipalityId);
        if (!mid) return fail(res, 400, 'El municipio seleccionado no existe.');
        nextIds = [mid];
      }
      if (campaign?.scope_type === 'municipality' && nextIds.length > 1) {
        return fail(res, 400, 'En campañas municipales (Alcaldía) no se pueden asignar varios municipios a un coordinador.');
      }
      for (const mid of nextIds) {
        const muni = await store.findMunicipalityById(mid);
        if (!muni) return fail(res, 400, 'El municipio seleccionado no existe.');
        if (campaign?.scope_type === 'municipality' && campaign.municipality && muni.name.trim().toLocaleLowerCase('es-CO') !== campaign.municipality.trim().toLocaleLowerCase('es-CO')) {
          return fail(res, 400, 'Solo puedes asignar el municipio configurado para esta campaña.');
        }
      }
      const member = await store.setCoordinatorMunicipalities(coordId, nextIds);
      await logAudit(session, Number(coord.campaign_id || campaign?.id || session.user.campaign_id || 0) || null, {
        action: 'territory_coordinator_assigned',
        entityType: 'territory',
        entityId: coordId,
        summary: `Actualizó municipios de ${coord.display_name}`,
        details: member?.municipalityName ? `Municipios: ${member.municipalityName}` : 'Sin municipios asignados',
      });
      return sendJson(res, 200, { ok: true, member });
    }

    // Asignación de barrios y veredas a líderes
    const leaderLocMatch = url.pathname.match(/^\/api\/leaders\/(\d+)\/localities$/);
    if (req.method === 'PUT' && leaderLocMatch) {
      const session = await requireSession(req, res, ['coordinator', 'candidate']);
      if (!session) return;
      const leaderId = toPositiveInt(leaderLocMatch[1]);
      const leader = leaderId && await store.findUserById(leaderId);
      if (!leader || leader.role !== 'leader' || !isSameCampaign(session, leader.campaign_id)) {
        if (leader && !isSameCampaign(session, leader.campaign_id)) {
          security.logEvent('cross_tenant_attempt', { userId: Number(session.user.id), targetUserId: leaderId, ip: security.getClientIp(req), path: url.pathname, status: 404 });
        }
        return fail(res, 404, 'No encontramos ese líder.');
      }
      if (session.user.role === 'coordinator' && Number(leader.coordinator_id) !== Number(session.user.id)) {
        return fail(res, 403, 'Solo puedes asignar territorios a líderes bajo tu supervisión.');
      }
      if (!leader.coordinator_id) {
        return fail(res, 400, 'Asigna primero un coordinador a este líder.');
      }
      const supervisorMunis = await store.getCoordinatorMunicipalities(Number(leader.coordinator_id));
      const allowedMuniIds = new Set(supervisorMunis.map((m) => m.id));
      if (!allowedMuniIds.size) {
        return fail(res, 400, 'El coordinador asignado aún no tiene un municipio configurado.');
      }
      const body = await readCheckedJson(req);
      if (!Array.isArray(body.localityIds)) return fail(res, 400, 'Envía la lista de barrios o veredas.');
      const uniqueIds = [...new Set(body.localityIds.map(toPositiveInt))];
      if (uniqueIds.some((id) => id === null)) return fail(res, 400, 'Uno de los territorios seleccionados no es válido.');

      for (const localityId of uniqueIds) {
        const loc = await store.findLocalityById(localityId);
        if (!loc) return fail(res, 400, 'Uno de los barrios o veredas no existe.');
        if (!allowedMuniIds.has(Number(loc.municipality_id))) {
          return fail(res, 400, 'Solo puedes asignar barrios o veredas dentro del municipio de su coordinador.');
        }
      }

      const localities = await store.replaceLeaderLocalities(leaderId, uniqueIds);
      const member = await store.getMemberById(leaderId);
      await logAudit(session, Number(leader.campaign_id || session.user.campaign_id || 0) || null, {
        action: 'territory_leader_assigned',
        entityType: 'territory',
        entityId: leaderId,
        summary: `Actualizó territorios de ${leader.display_name}`,
        details: `${localities.length} ${localities.length === 1 ? 'ubicación asignada' : 'ubicaciones asignadas'}`,
      });
      return sendJson(res, 200, { ok: true, localities, member });
    }

    // Puestos de votación y gestión de testigos
    if (route === 'GET /api/polling-stations') {
      const session = await requireSession(req, res, SUPPORTER_ROLES);
      if (!session) return;
      const campaign = await resolveSessionCampaign(session);
      const campaignId = campaign?.id ? Number(campaign.id) : null;
      const stations = campaignId ? await store.listPollingStations(campaignId) : [];
      return sendJson(res, 200, { stations });
    }

    if (route === 'POST /api/polling-stations') {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones de puestos.')) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const body = await readCheckedJson(req);
      if (!enforceMutationLoop(req, res, session, body)) return;
      const municipalityId = toPositiveInt(body.municipalityId);
      const muni = municipalityId && await store.findMunicipalityById(municipalityId);
      if (!muni) return fail(res, 400, 'Selecciona un municipio válido.');
      if (campaign.scope_type === 'municipality' && campaign.municipality && muni.name.trim().toLocaleLowerCase('es-CO') !== campaign.municipality.trim().toLocaleLowerCase('es-CO')) {
        return fail(res, 400, 'Solo puedes registrar puestos en el municipio de la campaña.');
      }
      const name = validateName(body.name, 120);
      if (!name) return fail(res, 400, 'Escribe el nombre del puesto de votación.');
      const tablesCount = Number(body.tablesCount);
      if (!Number.isInteger(tablesCount) || tablesCount < 1 || tablesCount > 500) {
        return fail(res, 400, 'La cantidad de mesas debe ser un número entero entre 1 y 500.');
      }
      try {
        const station = await store.createPollingStation({
          campaignId: Number(campaign.id),
          municipalityId,
          name,
          tablesCount,
        });
        await logAudit(session, Number(campaign.id), {
          action: 'polling_station_created',
          entityType: 'territory',
          entityId: station.id,
          summary: `Registró puesto "${station.name}" en ${station.municipalityName}`,
          details: `${station.tablesCount} ${station.tablesCount === 1 ? 'mesa' : 'mesas'} habilitadas`,
        });
        return sendJson(res, 201, { ok: true, station });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, 'Ese puesto ya está registrado en ese municipio.');
        throw error;
      }
    }

    const stationDeleteMatch = url.pathname.match(/^\/api\/polling-stations\/(\d+)$/);
    if (req.method === 'DELETE' && stationDeleteMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkAdminWriteRateLimit(Number(session.user.id)), 'admin_write_rate_limit', 'Demasiadas operaciones de puestos.')) return;
      const campaign = await resolveSessionCampaign(session);
      const stationId = toPositiveInt(stationDeleteMatch[1]);
      const station = stationId && await store.findPollingStationById(stationId);
      if (!station || !campaign || Number(station.campaignId) !== Number(campaign.id)) return fail(res, 404, 'No encontramos ese puesto de votación.');
      const deleted = await store.deletePollingStation(stationId);
      if (!deleted) return fail(res, 404, 'No encontramos ese puesto de votación.');
      await logAudit(session, Number(station.campaignId), {
        action: 'polling_station_deleted',
        entityType: 'territory',
        entityId: stationId,
        summary: `Eliminó puesto "${station.name}"`,
        details: station.municipalityName,
      });
      return sendJson(res, 200, { ok: true });
    }

    const witnessAssignMatch = url.pathname.match(/^\/api\/witnesses\/(\d+)\/assign$/);
    if (req.method === 'POST' && witnessAssignMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const witnessId = toPositiveInt(witnessAssignMatch[1]);
      const witness = witnessId && await store.findUserById(witnessId);
      if (!witness || witness.role !== 'witness') return fail(res, 404, 'No encontramos esa cuenta de testigo.');
      if (!witness.campaign_id || Number(witness.campaign_id) !== Number(campaign.id)) {
        return fail(res, 404, 'Ese testigo pertenece a otra campaña.');
      }
      const body = await readCheckedJson(req);
      const stationId = toPositiveInt(body.stationId);
      const station = stationId && await store.findPollingStationById(stationId);
      if (!station || Number(station.campaignId) !== Number(campaign.id)) {
        return fail(res, 400, 'Selecciona un puesto de votación configurado en esta campaña.');
      }
      const tableNum = Number(String(body.pollingTable || '').trim());
      if (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > station.tablesCount) {
        return fail(res, 400, `La mesa debe estar entre 1 y ${station.tablesCount} para ${station.name}.`);
      }
      const tableStr = String(tableNum);
      const currentAssignments = await store.listWitnessAssignments(Number(campaign.id));
      const conflict = currentAssignments.find((w) =>
        w.active
        && w.attendanceStatus !== 'absent'
        && Number(w.witnessUserId) !== witnessId
        && Number(w.municipalityId) === Number(station.municipalityId)
        && w.pollingPlace.trim().toLocaleLowerCase('es-CO') === station.name.trim().toLocaleLowerCase('es-CO')
        && String(w.pollingTable) === tableStr
      );
      if (conflict) {
        return fail(res, 409, `La mesa ${tableStr} de ${station.name} ya tiene asignado a ${conflict.witnessName}.`);
      }

      const assignment = await store.assignWitnessToTable({
        campaignId: Number(campaign.id),
        witnessUserId: witnessId,
        stationId: station.id,
        municipalityId: station.municipalityId,
        pollingPlace: station.name,
        pollingTable: tableStr,
      });
      await logAudit(session, Number(campaign.id), {
        action: 'witness_assigned',
        entityType: 'team',
        entityId: witnessId,
        summary: `Asignó testigo ${witness.display_name} a ${station.name} Mesa ${tableStr}`,
        details: station.municipalityName,
      });
      return sendJson(res, 200, { ok: true, assignment });
    }

    const witnessAttendanceMatch = url.pathname.match(/^\/api\/witnesses\/(\d+)\/attendance$/);
    if (req.method === 'POST' && witnessAttendanceMatch) {
      const session = await requireSession(req, res, ['candidate', 'chief', 'coordinator']);
      if (!session) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const witnessId = toPositiveInt(witnessAttendanceMatch[1]);
      const existing = witnessId && await store.getWitnessAssignment(witnessId);
      if (!existing || Number(existing.campaignId) !== Number(campaign.id)) {
        return fail(res, 404, 'Ese testigo aún no tiene una mesa asignada.');
      }
      if (session.user.role === 'coordinator') {
        const assignedMunis = await store.getCoordinatorMunicipalities(Number(session.user.id));
        if (!assignedMunis.some((m) => Number(m.id) === Number(existing.municipalityId))) {
          return fail(res, 403, 'Solo puedes confirmar asistencia de testigos en tus municipios asignados.');
        }
      }
      const body = await readCheckedJson(req);
      const attendanceStatus = String(body.attendanceStatus || '').trim();
      if (!['pending', 'attended', 'absent'].includes(attendanceStatus)) {
        return fail(res, 400, 'Estado de asistencia no válido (pending, attended o absent).');
      }
      if (attendanceStatus !== 'absent' && !existing.active) {
        const currentAssignments = await store.listWitnessAssignments(Number(campaign.id));
        const conflict = currentAssignments.find((w) =>
          w.active
          && w.attendanceStatus !== 'absent'
          && Number(w.witnessUserId) !== witnessId
          && Number(w.municipalityId) === Number(existing.municipalityId)
          && w.pollingPlace.trim().toLocaleLowerCase('es-CO') === existing.pollingPlace.trim().toLocaleLowerCase('es-CO')
          && String(w.pollingTable) === String(existing.pollingTable)
        );
        if (conflict) {
          return fail(res, 409, `Esa mesa ya fue reasignada a ${conflict.witnessName}. Asigna una nueva mesa al testigo.`);
        }
      }
      const assignment = await store.updateWitnessAttendance(witnessId, attendanceStatus, { name: session.user.display_name });
      await logAudit(session, Number(campaign.id), {
        action: 'witness_attendance_updated',
        entityType: 'team',
        entityId: witnessId,
        summary: `Registró asistencia "${attendanceStatus}" de ${assignment.witnessName}`,
        details: `${assignment.pollingPlace} · Mesa ${assignment.pollingTable}`,
      });
      return sendJson(res, 200, { ok: true, assignment });
    }

    // Simpatizantes
    const SUPPORTER_ROLES = ['candidate', 'chief', 'coordinator', 'leader'];
    const SUPPORTER_STATUSES = new Set(['pending', 'verified', 'invalid', 'retired']);

    const getScopedSupporters = async (session, campaignId, extraFilters = null) => {
      const merged = (base) => (extraFilters ? { ...base, ...extraFilters } : base);
      if (session.user.role === 'candidate' || session.user.role === 'chief') {
        return await store.listSupporters(campaignId, extraFilters || null);
      }
      if (session.user.role === 'leader') {
        return await store.listSupporters(campaignId, merged({ assignedLeaderId: Number(session.user.id) }));
      }
      if (session.user.role === 'coordinator') {
        const leaders = await store.listCoordinatorLeaders(Number(session.user.id));
        const supervisedIds = leaders.map((l) => Number(l.id));
        return await store.listSupporters(campaignId, merged({
          registeredByUserId: Number(session.user.id),
          assignedLeaderIds: supervisedIds,
        }));
      }
      return [];
    };

    const canManageSupporter = async (session, supporter) => {
      if (!supporter) return false;
      const campaignId = session.user.campaign_id ? Number(session.user.campaign_id) : null;
      if (!campaignId || !supporter.campaignId || Number(supporter.campaignId) !== campaignId) return false;
      if (session.user.role === 'candidate' || session.user.role === 'chief') return true;
      if (session.user.role === 'leader') {
        return Number(supporter.assignedLeaderId) === Number(session.user.id);
      }
      if (session.user.role === 'coordinator') {
        if (Number(supporter.registeredByUserId) === Number(session.user.id)) return true;
        if (!supporter.assignedLeaderId) return false;
        const leader = await store.findUserById(Number(supporter.assignedLeaderId));
        return Boolean(leader && Number(leader.coordinator_id) === Number(session.user.id));
      }
      if (session.user.role === 'witness') {
        const wa = await store.getWitnessAssignment(Number(session.user.id));
        return Boolean(
          wa && wa.active && wa.attendanceStatus !== 'absent'
          && Number(supporter.campaignId) === Number(wa.campaignId)
          && Number(supporter.municipalityId) === Number(wa.municipalityId)
          && String(supporter.pollingPlace || '').trim().toLocaleLowerCase('es-CO') === String(wa.pollingPlace || '').trim().toLocaleLowerCase('es-CO')
          && String(supporter.pollingTable || '').trim().toLocaleLowerCase('es-CO') === String(wa.pollingTable || '').trim().toLocaleLowerCase('es-CO')
        );
      }
      return false;
    };

    const validateSupporterStationAndTable = async (campaignId, municipalityId, pollingPlace, pollingTable) => {
      if (!municipalityId || (!pollingPlace && !pollingTable)) return { pollingPlace, pollingTable };
      const stations = await store.listPollingStations(campaignId);
      const muniStations = stations.filter((st) => Number(st.municipalityId) === Number(municipalityId));
      if (!muniStations.length) return { pollingPlace, pollingTable };
      if (!pollingPlace) return { pollingPlace, pollingTable };
      const matched = muniStations.find((st) => st.name.trim().toLocaleLowerCase('es-CO') === pollingPlace.trim().toLocaleLowerCase('es-CO'));
      if (!matched) {
        return { error: `Selecciona un puesto de votación configurado en ese municipio (${muniStations.map((s) => s.name).join(', ')}).` };
      }
      if (pollingTable) {
        const tNum = Number(pollingTable);
        if (!Number.isInteger(tNum) || tNum < 1 || tNum > matched.tablesCount) {
          return { error: `Para ${matched.name}, elige una mesa válida entre 1 y ${matched.tablesCount}.` };
        }
        return { pollingPlace: matched.name, pollingTable: String(tNum) };
      }
      return { pollingPlace: matched.name, pollingTable };
    };

    const validateOptionalTerritory = async (body, existing = null) => {
      let municipalityId = existing ? existing.municipalityId : null;
      if (body.municipalityId !== undefined) {
        if (body.municipalityId === null || body.municipalityId === '') {
          municipalityId = null;
        } else {
          municipalityId = toPositiveInt(body.municipalityId);
          if (!municipalityId || !(await store.findMunicipalityById(municipalityId))) {
            return { error: 'El municipio seleccionado no existe.' };
          }
        }
      }
      let localityId = existing ? existing.localityId : null;
      if (body.localityId !== undefined) {
        if (body.localityId === null || body.localityId === '') {
          localityId = null;
        } else {
          localityId = toPositiveInt(body.localityId);
          const loc = localityId ? await store.findLocalityById(localityId) : null;
          if (!loc) return { error: 'El barrio o vereda seleccionado no existe.' };
          if (municipalityId && Number(loc.municipality_id) !== Number(municipalityId)) {
            return { error: 'El barrio o vereda no pertenece al municipio seleccionado.' };
          }
          if (!municipalityId) municipalityId = Number(loc.municipality_id);
        }
      }
      return { municipalityId, localityId };
    };

    if (route === 'GET /api/supporters') {
      const session = await requireSession(req, res, SUPPORTER_ROLES);
      if (!session) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const rawLimit = url.searchParams.get('limit');
      const rawOffset = url.searchParams.get('offset');
      const rawCursor = url.searchParams.get('cursor');
      const rawStatus = url.searchParams.get('status');
      const rawSearch = url.searchParams.get('search');
      const skipSummary = url.searchParams.get('includeSummary') === '0';
      const hasPaginationOrFilter = [rawLimit, rawOffset, rawCursor, rawStatus, rawSearch].some((v) => v !== null && v !== '') || skipSummary;
      if (!hasPaginationOrFilter) {
        const supporters = await getScopedSupporters(session, Number(campaign.id));
        return sendJson(res, 200, { supporters, summary: summarizeSupporters(supporters) });
      }
      const limit = rawLimit !== null && rawLimit !== ''
        ? parseBoundedInt(rawLimit, { min: 1, max: 200 })
        : 50;
      if (limit === null) return fail(res, 400, 'El parámetro limit debe ser un entero entre 1 y 200.');
      const offset = rawOffset !== null && rawOffset !== ''
        ? parseBoundedInt(rawOffset, { min: 0, max: 1_000_000 })
        : 0;
      if (offset === null) return fail(res, 400, 'El parámetro offset debe ser un entero mayor o igual a 0.');
      let cursor = null;
      if (rawCursor !== null && rawCursor !== '') {
        cursor = toPositiveInt(rawCursor);
        if (cursor === null) return fail(res, 400, 'El parámetro cursor debe ser un identificador positivo.');
      }
      const allowedStatusFilters = new Set(['all', 'verified', 'pending', 'invalid', 'retired']);
      const statusFilter = rawStatus !== null && rawStatus !== '' ? rawStatus.trim().toLowerCase() : 'all';
      if (!validateEnum(statusFilter, allowedStatusFilters)) {
        return fail(res, 400, 'El filtro de estado no es válido.');
      }
      let searchTerm = '';
      if (rawSearch !== null && rawSearch !== '') {
        if (hasUnsafeControlChars(rawSearch) || rawSearch.length > 80) {
          return fail(res, 400, 'La búsqueda no puede superar 80 caracteres ni contener caracteres de control.');
        }
        searchTerm = rawSearch.trim().toLocaleLowerCase('es-CO');
      }
      // Fast-path keyset pushdown (O(limit) memory) when summary and full-text search are not requested
      if (skipSummary && !searchTerm && session.user.role !== 'coordinator') {
        const extra = {
          limit: limit + 1,
          ...(cursor !== null ? { cursor } : (offset > 0 ? { offset } : {})),
          ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        };
        const rows = await getScopedSupporters(session, Number(campaign.id), extra);
        const hasMore = rows.length > limit;
        const pageItems = hasMore ? rows.slice(0, limit) : rows;
        const nextCursor = hasMore && pageItems.length > 0 ? Number(pageItems[pageItems.length - 1].id) : null;
        return sendJson(res, 200, {
          supporters: pageItems,
          pagination: { total: null, limit, offset: cursor !== null ? 0 : offset, hasMore, nextCursor },
        });
      }
      const supporters = await getScopedSupporters(session, Number(campaign.id));
      const summary = summarizeSupporters(supporters);
      const filtered = supporters
        .filter((s) => {
          if (statusFilter !== 'all' && s.status !== statusFilter) return false;
          if (!searchTerm) return true;
          return [s.fullName, s.documentNumber, s.municipalityName, s.localityName, s.pollingPlace, s.assignedLeaderName]
            .filter(Boolean)
            .some((v) => String(v).toLocaleLowerCase('es-CO').includes(searchTerm));
        })
        .sort((a, b) => Number(b.id) - Number(a.id));
      const total = filtered.length;
      const afterCursor = cursor !== null
        ? filtered.filter((s) => Number(s.id) < cursor)
        : filtered.slice(offset);
      const pageItems = afterCursor.slice(0, limit);
      const hasMore = afterCursor.length > pageItems.length;
      const nextCursor = hasMore && pageItems.length > 0 ? Number(pageItems[pageItems.length - 1].id) : null;
      return sendJson(res, 200, {
        supporters: pageItems,
        summary,
        pagination: { total, limit, offset: cursor !== null ? 0 : offset, hasMore, nextCursor },
      });
    }

    if (route === 'POST /api/supporters/lookup') {
      const session = await requireSession(req, res, ['global_admin', ...SUPPORTER_ROLES]);
      if (!session) return;
      const lookupRate = security.checkLookupRateLimit(Number(session.user.id));
      if (!lookupRate.allowed) {
        security.logEvent('lookup_rate_limit', { userId: Number(session.user.id), ip: security.getClientIp(req), status: 429 });
        return sendJson(
          res,
          429,
          { error: `Límite de consultas alcanzado. Espera ${lookupRate.retryAfterSec} segundos.` },
          { 'Retry-After': String(lookupRate.retryAfterSec) },
        );
      }
      const body = await readCheckedJson(req);
      const doc = normalizeSupporterDoc(body.documentNumber);
      if (!doc) return fail(res, 400, 'Escribe un número de documento válido para consultar.');

      if (session.user.role !== 'global_admin') {
        const campaign = await resolveSessionCampaign(session);
        if (campaign?.id) {
          const existing = await store.findSupporterByDocument(Number(campaign.id), doc);
          if (existing) {
            const canView = await canManageSupporter(session, existing);
            return sendJson(res, 200, {
              ok: true,
              documentNumber: doc,
              duplicate: true,
              status: 'duplicate',
              candidateResult: null,
              existingSupporter: canView ? {
                id: Number(existing.id),
                documentNumber: existing.documentNumber,
                fullName: existing.fullName,
                phone: existing.phone || null,
                municipalityName: existing.municipalityName || null,
                localityName: existing.localityName || null,
                pollingPlace: existing.pollingPlace || null,
                pollingTable: existing.pollingTable || null,
                status: existing.status,
                voted: Boolean(existing.voted),
                assignedLeaderName: existing.assignedLeaderName || null,
                registeredByName: existing.registeredByName || null,
              } : null,
              message: canView
                ? `Este documento ya está registrado en esta campaña (${existing.fullName}).`
                : 'Este documento ya se encuentra registrado en esta campaña bajo otra asignación.',
            });
          }
        }
      }

      const cfg = await store.getApiConfigRaw();
      if (!cfg) {
        return sendJson(res, 200, {
          ok: true,
          documentNumber: doc,
          duplicate: false,
          existingSupporter: null,
          status: 'not_configured',
          candidateResult: null,
          message: 'Disponible para registro en esta campaña. Configura una API electoral si deseas autocompletar datos.',
        });
      }
      const cacheKey = `${cfg.base_url}|${cfg.http_method}|${cfg.doc_param}|${doc}`;
      if (lookupCacheTtlMs > 0) {
        const cached = lookupCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return sendJson(res, 200, {
            ok: true,
            documentNumber: doc,
            duplicate: false,
            existingSupporter: null,
            cached: true,
            ...cached.interpreted,
          });
        }
      }

      const pendingLookup = lookupInFlight.get(cacheKey);
      if (pendingLookup) {
        const interpreted = await pendingLookup;
        if (interpreted?.budgetBlocked) {
          return sendJson(
            res,
            429,
            { error: `Presupuesto diario de consultas externas alcanzado. Espera ${interpreted.retryAfterSec} segundos.` },
            { 'Retry-After': String(interpreted.retryAfterSec) },
          );
        }
        return sendJson(res, 200, {
          ok: true,
          documentNumber: doc,
          duplicate: false,
          existingSupporter: null,
          deduped: true,
          ...interpreted,
        });
      }

      const dailyBudget = security.checkExternalApiDailyBudget();
      if (!dailyBudget.allowed) {
        security.logEvent('external_api_daily_budget_exceeded', {
          userId: Number(session.user.id),
          ip: security.getClientIp(req),
          status: 429,
        });
        return sendJson(
          res,
          429,
          { error: `Presupuesto diario de consultas externas alcanzado. Espera ${dailyBudget.retryAfterSec} segundos.` },
          { 'Retry-After': String(dailyBudget.retryAfterSec) },
        );
      }

      const lookupPromise = (async () => {
        const probe = await probeElectoralApi(cfg, doc, fetchImpl, {
          encryptionKey,
          legacyEncryptionKey,
          allowPrivate: allowPrivateApiUrls,
          lookupFn: activeDnsLookup,
        });
        await store.recordApiUsage(Number(session.user.id), probe.status === 'ok');
        const interpreted = interpretElectoralLookup(probe);
        if (lookupCacheTtlMs > 0 && interpreted.status !== 'error') {
          setBoundedCache(lookupCache, cacheKey, {
            interpreted,
            expiresAt: Date.now() + lookupCacheTtlMs,
          }, MAX_LOOKUP_CACHE_ENTRIES);
        }
        emitLiveUpdate({ topic: 'api', notifyAdmin: true });
        return interpreted;
      })();

      lookupInFlight.set(cacheKey, lookupPromise);
      let interpreted;
      try {
        interpreted = await lookupPromise;
      } finally {
        if (lookupInFlight.get(cacheKey) === lookupPromise) {
          lookupInFlight.delete(cacheKey);
        }
      }
      return sendJson(res, 200, {
        ok: true,
        documentNumber: doc,
        duplicate: false,
        existingSupporter: null,
        cached: false,
        ...interpreted,
      });
    }

    if (route === 'POST /api/supporters') {
      const session = await requireSession(req, res, SUPPORTER_ROLES);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkSupporterWriteRateLimit(Number(session.user.id)), 'supporter_write_rate_limit', 'Límite de registro de simpatizantes alcanzado.')) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const body = await readCheckedJson(req);
      if (!enforceMutationLoop(req, res, session, body)) return;
      if (body.acceptedSupport !== true) {
        return fail(res, 400, 'Debes confirmar la aceptación y autorización de tratamiento de datos personales antes de guardar.');
      }
      const documentNumber = normalizeSupporterDoc(body.documentNumber);
      if (!documentNumber) {
        return fail(res, 400, 'Escribe el número de documento completo (4 a 30 caracteres alfanuméricos).');
      }
      const fullName = validatePersonName(body.fullName, 100);
      if (!fullName) return fail(res, 400, 'Escribe el nombre completo del simpatizante.');
      const phone = body.phone !== undefined && body.phone !== null && body.phone !== ''
        ? validatePhone(body.phone, { min: 7, max: 25 })
        : null;
      if (body.phone !== undefined && body.phone !== null && body.phone !== '' && !phone) {
        return fail(res, 400, 'Escribe un número de teléfono válido.');
      }
      const territory = await validateOptionalTerritory(body);
      if (territory.error) return fail(res, 400, territory.error);
      if (session.user.role === 'coordinator' && territory.municipalityId) {
        const assignedMunis = await store.getCoordinatorMunicipalities(Number(session.user.id));
        if (assignedMunis.length > 0 && !assignedMunis.some((m) => Number(m.id) === Number(territory.municipalityId))) {
          security.logEvent('cross_territory_attempt', {
            userId: Number(session.user.id),
            municipalityId: Number(territory.municipalityId),
            ip: security.getClientIp(req),
            path: url.pathname,
            status: 403,
          });
          return fail(res, 403, 'Solo puedes registrar simpatizantes dentro de tus municipios asignados.');
        }
      }
      const ppCheck = validatePollingPlace(body.pollingPlace);
      if (!ppCheck.ok) return fail(res, 400, ppCheck.error);
      const ptCheck = validatePollingTable(body.pollingTable);
      if (!ptCheck.ok) return fail(res, 400, ptCheck.error);
      const apiLookupStatus = body.apiLookupStatus === undefined || body.apiLookupStatus === null || body.apiLookupStatus === ''
        ? 'none'
        : (validateEnum(body.apiLookupStatus, ALLOWED_LOOKUP_STATUSES) ? body.apiLookupStatus.trim() : null);
      if (apiLookupStatus === null) return fail(res, 400, 'Estado de consulta no válido.');
      const stationCheck = await validateSupporterStationAndTable(Number(campaign.id), territory.municipalityId, ppCheck.value, ptCheck.value);
      if (stationCheck.error) return fail(res, 400, stationCheck.error);
      const pollingPlace = stationCheck.pollingPlace;
      const pollingTable = stationCheck.pollingTable;

      let assignedLeaderId = null;
      if (session.user.role === 'leader') {
        assignedLeaderId = Number(session.user.id);
      } else if (body.assignedLeaderId !== undefined && body.assignedLeaderId !== null && body.assignedLeaderId !== '') {
        assignedLeaderId = toPositiveInt(body.assignedLeaderId);
        const leader = assignedLeaderId && await store.findUserById(assignedLeaderId);
        if (!leader || leader.role !== 'leader' || !leader.campaign_id || Number(leader.campaign_id) !== Number(campaign.id)) {
          return fail(res, 400, 'El líder seleccionado no existe.');
        }
        if (session.user.role === 'coordinator' && Number(leader.coordinator_id) !== Number(session.user.id)) {
          return fail(res, 403, 'Solo puedes asignar simpatizantes a líderes bajo tu supervisión.');
        }
      }

      const duplicate = await store.findSupporterByDocument(Number(campaign.id), documentNumber);
      if (duplicate) {
        const canSeeDup = await canManageSupporter(session, duplicate);
        if (!canSeeDup) {
          return sendJson(res, 409, {
            error: 'Ya existe un simpatizante registrado con ese documento en la campaña.',
          });
        }
        return sendJson(res, 409, {
          error: `Ya existe un simpatizante registrado con el documento ${documentNumber} (${duplicate.fullName}).`,
          existingSupporter: {
            id: duplicate.id,
            fullName: duplicate.fullName,
            status: duplicate.status,
            assignedLeaderName: duplicate.assignedLeaderName,
          },
        });
      }

      const status = resolveSupporterComputedStatus({
        municipalityId: territory.municipalityId,
        pollingPlace,
        pollingTable,
      });

      try {
        const supporter = await store.createSupporter({
          campaignId: Number(campaign.id),
          documentNumber,
          fullName,
          phone,
          municipalityId: territory.municipalityId,
          localityId: territory.localityId,
          pollingPlace,
          pollingTable,
          status,
          acceptedByUserId: Number(session.user.id),
          acceptedByName: session.user.display_name,
          registeredByUserId: Number(session.user.id),
          registeredByName: session.user.display_name,
          assignedLeaderId,
          apiLookupStatus,
          apiResultConfirmed: Boolean(body.apiResultConfirmed),
        });
        await logAudit(session, Number(campaign.id), {
          action: 'supporter_created',
          entityType: 'supporter',
          entityId: supporter.id,
          summary: `Registró al simpatizante ${supporter.fullName} (Doc: ${supporter.documentNumber})`,
          details: `Estado: ${supporter.status}${supporter.municipalityName ? ` · Municipio: ${supporter.municipalityName}` : ''}`,
          affectedLeaderIds: assignedLeaderId ? [Number(assignedLeaderId)] : [],
        });
        requestFineInvalidated.add(req);
        return sendJson(res, 201, { ok: true, supporter });
      } catch (error) {
        if (error.code === 'DUPLICATE') {
          return fail(res, 409, `Ya existe un simpatizante registrado con el documento ${documentNumber}.`);
        }
        throw error;
      }
    }

    const supporterMatch = url.pathname.match(/^\/api\/supporters\/(\d+)$/);
    if (req.method === 'PATCH' && supporterMatch) {
      const session = await requireSession(req, res, SUPPORTER_ROLES);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkSupporterWriteRateLimit(Number(session.user.id)), 'supporter_write_rate_limit', 'Límite de actualización de simpatizantes alcanzado.')) return;
      const supporterId = toPositiveInt(supporterMatch[1]);
      const existing = supporterId && await store.findSupporterById(supporterId);
      if (!(await canManageSupporter(session, existing))) {
        return fail(res, 404, 'No encontramos ese simpatizante dentro de tu alcance.');
      }
      const body = await readCheckedJson(req);
      if (!enforceMutationLoop(req, res, session, body)) return;
      const documentNumber = body.documentNumber !== undefined
        ? normalizeSupporterDoc(body.documentNumber)
        : existing.documentNumber;
      if (!documentNumber) return fail(res, 400, 'Escribe un número de documento válido.');
      const fullName = body.fullName !== undefined ? validatePersonName(body.fullName, 100) : formatPersonName(existing.fullName);
      if (!fullName) return fail(res, 400, 'Escribe el nombre completo del simpatizante.');
      const phone = body.phone !== undefined
        ? (body.phone === null || body.phone === '' ? null : validatePhone(body.phone, { min: 7, max: 25 }))
        : existing.phone;
      if (body.phone !== undefined && body.phone !== null && body.phone !== '' && !phone) {
        return fail(res, 400, 'Escribe un número de teléfono válido.');
      }
      const territory = await validateOptionalTerritory(body, existing);
      if (territory.error) return fail(res, 400, territory.error);
      if (
        session.user.role === 'coordinator'
        && territory.municipalityId
        && Number(territory.municipalityId) !== Number(existing.municipalityId || 0)
      ) {
        const assignedMunis = await store.getCoordinatorMunicipalities(Number(session.user.id));
        if (assignedMunis.length > 0 && !assignedMunis.some((m) => Number(m.id) === Number(territory.municipalityId))) {
          security.logEvent('cross_territory_attempt', {
            userId: Number(session.user.id),
            municipalityId: Number(territory.municipalityId),
            ip: security.getClientIp(req),
            path: url.pathname,
            status: 403,
          });
          return fail(res, 403, 'Solo puedes asignar simpatizantes a tus municipios autorizados.');
        }
      }

      let rawPollingPlace = existing.pollingPlace;
      if (body.pollingPlace !== undefined) {
        const ppCheck = validatePollingPlace(body.pollingPlace);
        if (!ppCheck.ok) return fail(res, 400, ppCheck.error);
        rawPollingPlace = ppCheck.value;
      }
      let rawPollingTable = existing.pollingTable;
      if (body.pollingTable !== undefined) {
        const ptCheck = validatePollingTable(body.pollingTable);
        if (!ptCheck.ok) return fail(res, 400, ptCheck.error);
        rawPollingTable = ptCheck.value;
      }
      let nextApiLookupStatus = existing.apiLookupStatus;
      if (body.apiLookupStatus !== undefined) {
        if (body.apiLookupStatus === null || body.apiLookupStatus === '') {
          nextApiLookupStatus = 'none';
        } else if (validateEnum(body.apiLookupStatus, ALLOWED_LOOKUP_STATUSES)) {
          nextApiLookupStatus = body.apiLookupStatus.trim();
        } else {
          return fail(res, 400, 'Estado de consulta no válido.');
        }
      }
      const stationCheck = await validateSupporterStationAndTable(Number(existing.campaignId), territory.municipalityId, rawPollingPlace, rawPollingTable);
      if (stationCheck.error) return fail(res, 400, stationCheck.error);
      const pollingPlace = stationCheck.pollingPlace;
      const pollingTable = stationCheck.pollingTable;

      let assignedLeaderId = existing.assignedLeaderId;
      if (body.assignedLeaderId !== undefined && session.user.role !== 'leader') {
        if (body.assignedLeaderId === null || body.assignedLeaderId === '') {
          assignedLeaderId = null;
        } else {
          assignedLeaderId = toPositiveInt(body.assignedLeaderId);
          const leader = assignedLeaderId && await store.findUserById(assignedLeaderId);
          if (!leader || leader.role !== 'leader' || !leader.campaign_id || Number(leader.campaign_id) !== Number(existing.campaignId)) return fail(res, 400, 'El líder seleccionado no existe.');
          if (session.user.role === 'coordinator' && Number(leader.coordinator_id) !== Number(session.user.id)) {
            return fail(res, 403, 'Solo puedes asignar simpatizantes a líderes bajo tu supervisión.');
          }
        }
      }

      if (documentNumber.toLowerCase() !== String(existing.documentNumber).toLowerCase()) {
        const dup = await store.findSupporterByDocument(Number(existing.campaignId), documentNumber);
        if (dup && dup.id !== existing.id) {
          return fail(res, 409, `Ya existe un simpatizante registrado con el documento ${documentNumber}.`);
        }
      }

      let nextStatus = existing.status;
      if (existing.status === 'pending' && resolveSupporterComputedStatus({ municipalityId: territory.municipalityId, pollingPlace, pollingTable }) === 'verified') {
        nextStatus = 'verified';
      }

      try {
        const supporter = await store.updateSupporter(existing.id, {
          documentNumber,
          fullName,
          phone,
          municipalityId: territory.municipalityId,
          localityId: territory.localityId,
          pollingPlace,
          pollingTable,
          status: nextStatus,
          apiLookupStatus: nextApiLookupStatus,
          apiResultConfirmed: body.apiResultConfirmed !== undefined ? Boolean(body.apiResultConfirmed) : existing.apiResultConfirmed,
          assignedLeaderId,
        });
        await logAudit(session, Number(existing.campaignId), {
          action: 'supporter_updated',
          entityType: 'supporter',
          entityId: supporter.id,
          summary: `Actualizó datos de ${supporter.fullName} (Doc: ${supporter.documentNumber})`,
          details: `Estado: ${supporter.status}${supporter.pollingPlace ? ` · Puesto: ${supporter.pollingPlace}` : ''}${supporter.pollingTable ? ` Mesa ${supporter.pollingTable}` : ''}`,
          affectedLeaderIds: [existing.assignedLeaderId, assignedLeaderId].filter(Boolean).map(Number),
        });
        requestFineInvalidated.add(req);
        return sendJson(res, 200, { ok: true, supporter });
      } catch (error) {
        if (error.code === 'DUPLICATE') return fail(res, 409, `Ya existe un simpatizante registrado con el documento ${documentNumber}.`);
        throw error;
      }
    }

    const supporterStatusMatch = url.pathname.match(/^\/api\/supporters\/(\d+)\/status$/);
    if (req.method === 'POST' && supporterStatusMatch) {
      const session = await requireSession(req, res, SUPPORTER_ROLES);
      if (!session) return;
      const supporterId = toPositiveInt(supporterStatusMatch[1]);
      const existing = supporterId && await store.findSupporterById(supporterId);
      if (!(await canManageSupporter(session, existing))) {
        return fail(res, 404, 'No encontramos ese simpatizante dentro de tu alcance.');
      }
      const body = await readCheckedJson(req);
      let nextStatus = String(body.status || '').trim();
      if (!SUPPORTER_STATUSES.has(nextStatus)) return fail(res, 400, 'Estado no válido.');

      if (existing.status === 'retired' && nextStatus !== 'retired') {
        if (session.user.role !== 'coordinator') {
          return fail(res, 403, 'Solo el coordinador supervisor puede reactivar un registro retirado.');
        }
        nextStatus = resolveSupporterComputedStatus(existing);
      } else if (nextStatus === 'invalid' || (existing.status === 'invalid' && nextStatus === 'verified')) {
        if (!['leader', 'coordinator'].includes(session.user.role)) {
          return fail(res, 403, 'Solo el líder asignado o su coordinador pueden verificar o marcar inválido.');
        }
        if (nextStatus === 'verified') {
          nextStatus = resolveSupporterComputedStatus(existing);
        }
      }

      const supporter = await store.setSupporterStatus(existing.id, nextStatus, {
        name: session.user.display_name,
        role: session.user.role,
      });
      await logAudit(session, Number(existing.campaignId), {
        action: 'supporter_status_changed',
        entityType: 'supporter',
        entityId: supporter.id,
        summary: `Cambió estado de ${supporter.fullName} a "${nextStatus}"`,
        details: `Doc: ${supporter.documentNumber} · Anterior: ${existing.status} → Nuevo: ${nextStatus}`,
        affectedLeaderIds: existing.assignedLeaderId ? [Number(existing.assignedLeaderId)] : [],
      });
      requestFineInvalidated.add(req);
      return sendJson(res, 200, { ok: true, supporter });
    }

    const supporterSweepMatch = url.pathname.match(/^\/api\/supporters\/(\d+)\/sweep$/);
    if (req.method === 'POST' && supporterSweepMatch) {
      const session = await requireSession(req, res, [...SUPPORTER_ROLES, 'witness']);
      if (!session) return;
      const supporterId = toPositiveInt(supporterSweepMatch[1]);
      const existing = supporterId && await store.findSupporterById(supporterId);
      if (!(await canManageSupporter(session, existing))) {
        return fail(res, 404, 'No encontramos ese simpatizante dentro de tu alcance.');
      }
      if (existing.status !== 'verified') {
        return fail(res, 400, 'Solo puedes marcar en el barrido a simpatizantes verificados activos.');
      }
      const body = await readCheckedJson(req);
      if (typeof body.voted !== 'boolean') {
        return fail(res, 400, 'Indica si el simpatizante ya votó (true o false).');
      }
      const supporter = await store.setSupporterVoted(existing.id, body.voted, {
        userId: session.user.id,
        name: session.user.display_name,
      });
      await logAudit(session, Number(existing.campaignId), {
        action: body.voted ? 'supporter_voted' : 'supporter_vote_undone',
        entityType: 'supporter',
        entityId: supporter.id,
        summary: body.voted
          ? `Marcó voto de ${supporter.fullName}`
          : `Deshizo marca de voto de ${supporter.fullName}`,
        details: `Doc: ${supporter.documentNumber}${supporter.pollingPlace ? ` · Puesto: ${supporter.pollingPlace}` : ''}${supporter.pollingTable ? ` Mesa ${supporter.pollingTable}` : ''}`,
        affectedLeaderIds: existing.assignedLeaderId ? [Number(existing.assignedLeaderId)] : [],
      });
      requestFineInvalidated.add(req);
      return sendJson(res, 200, { ok: true, supporter });
    }

    if (route === 'GET /api/audit') {
      const session = await requireSession(req, res, ['candidate', 'chief']);
      if (!session) return;
      const campaign = await resolveSessionCampaign(session);
      const campaignId = campaign?.id ? Number(campaign.id) : (session.user.campaign_id ? Number(session.user.campaign_id) : null);
      const logs = await store.listAuditLogs(campaignId, { limit: 200 });
      security.logEvent('sensitive_audit_read', { userId: Number(session.user.id), role: session.user.role, campaignId, status: 200 });
      return sendJson(res, 200, { logs });
    }

    if (route === 'GET /api/reports/export') {
      const session = await requireSession(req, res, ['candidate', 'chief', 'coordinator']);
      if (!session) return;
      if (!enforceOpRateLimit(res, req, session, security.checkExportRateLimit(Number(session.user.id)), 'export_rate_limit', 'Límite de exportación de reportes alcanzado.')) return;
      const campaign = await resolveSessionCampaign(session);
      if (!campaign) return fail(res, 409, 'Primero configura el alcance de la campaña.');
      const campaignId = Number(campaign.id);
      const scope = String(url.searchParams.get('scope') || 'supporters').trim();
      if (!['supporters', 'goals', 'territories'].includes(scope)) {
        return fail(res, 400, 'Tipo de reporte no válido (usa supporters, goals o territories).');
      }
      const rawFormat = url.searchParams.get('format');
      const reqFormat = rawFormat === null ? '' : String(rawFormat).trim().toLowerCase();
      if (!ALLOWED_EXPORT_FORMATS.has(reqFormat)) {
        return fail(res, 400, 'Formato de exportación no válido (usa xlsx o csv).');
      }

      const [allSupporters, allTeam, allMunis, allLocs, allCampaigns] = await Promise.all([
        store.listSupporters(campaignId),
        store.listTeam(),
        store.listMunicipalities(),
        store.listLocalities(),
        store.listCampaigns(),
      ]);

      const strictIsolation = allCampaigns.length > 1;
      const campaignTeam = allTeam.filter((m) => (m.campaignId ? Number(m.campaignId) === campaignId : !strictIsolation));
      const isCoord = session.user.role === 'coordinator';
      const coordId = Number(session.user.id);

      let scopedSupporters = allSupporters;
      let scopedTeam = campaignTeam;
      let scopedMunis = allMunis;
      let scopedLocs = allLocs;

      if (isCoord) {
        const assignedMunis = await store.getCoordinatorMunicipalities(coordId);
        const allowedMuniIds = new Set(assignedMunis.map((m) => Number(m.id)));
        const myLeaders = campaignTeam.filter((m) => m.role === 'leader' && Number(m.coordinatorId) === coordId);
        const leaderIds = new Set(myLeaders.map((l) => Number(l.id)));
        scopedSupporters = allSupporters.filter(
          (s) => Number(s.registeredByUserId) === coordId || leaderIds.has(Number(s.assignedLeaderId)),
        );
        scopedTeam = myLeaders;
        scopedMunis = assignedMunis;
        scopedLocs = allLocs.filter((l) => allowedMuniIds.has(Number(l.municipalityId)));
      } else if (campaign.scope_type === 'municipality' && campaign.municipality) {
        const targetName = campaign.municipality.trim().toLocaleLowerCase('es-CO');
        scopedMunis = allMunis.filter((m) => m.name.trim().toLocaleLowerCase('es-CO') === targetName);
        const allowedMuniIds = new Set(scopedMunis.map((m) => Number(m.id)));
        scopedLocs = allLocs.filter((l) => allowedMuniIds.has(Number(l.municipalityId)));
      }

      let sheetName = 'Reporte';
      let headers = [];
      let rows = [];
      if (scope === 'supporters') {
        sheetName = 'Simpatizantes';
        headers = ['ID', 'Documento', 'Nombre completo', 'Teléfono', 'Municipio', 'Barrio / Vereda', 'Puesto de votación', 'Mesa', 'Estado', 'Votó (Barrido)', 'Líder asignado', 'Registrado por', 'Aceptación confirmada por', 'Fecha registro'];
        rows = scopedSupporters.map((s) => [
          s.id,
          s.documentNumber,
          s.fullName,
          s.phone || '',
          s.municipalityName || '',
          s.localityName ? `${s.localityName} (${s.localityKind || ''})` : '',
          s.pollingPlace || '',
          s.pollingTable || '',
          s.status,
          s.status === 'verified' ? (s.voted ? 'Sí' : 'No') : 'No aplica',
          s.assignedLeaderName || '',
          s.registeredByName || '',
          s.acceptedByName || '',
          s.createdAt || '',
        ]);
      } else if (scope === 'goals') {
        sheetName = 'Metas';
        const allLeaders = scopedTeam.filter((m) => m.role === 'leader');
        const targets = isCoord
          ? allLeaders
          : scopedTeam.filter((m) => m.role === 'coordinator' || m.role === 'leader');
        headers = ['Nombre', 'Usuario', 'Rol', 'Territorio', 'Meta', 'Elegibles', 'Verificados', 'Pendientes', 'Excluidos', 'Cumplimiento (%)'];
        rows = targets.map((m) => {
          const mSups = m.role === 'leader'
            ? scopedSupporters.filter((s) => Number(s.assignedLeaderId) === Number(m.id))
            : (() => {
                const cLeaders = new Set(allLeaders.filter((l) => Number(l.coordinatorId) === Number(m.id)).map((l) => Number(l.id)));
                return scopedSupporters.filter((s) => Number(s.registeredByUserId) === Number(m.id) || cLeaders.has(Number(s.assignedLeaderId)));
              })();
          const ver = mSups.filter((s) => s.status === 'verified').length;
          const pen = mSups.filter((s) => s.status === 'pending').length;
          const exc = mSups.filter((s) => s.status === 'invalid' || s.status === 'retired').length;
          const elig = ver + pen;
          const goal = Number(m.goalTarget || 0);
          const pct = goal > 0 ? Math.round((elig / goal) * 100) : 0;
          return [
            m.displayName,
            `@${m.username}`,
            m.role,
            m.municipalityName || m.coordinatorName || '',
            goal,
            elig,
            ver,
            pen,
            exc,
            `${pct}%`,
          ];
        });
      } else {
        sheetName = 'Territorios';
        headers = ['Municipio', 'Barrios y veredas', 'Coordinadores', 'Líderes', 'Simpatizantes elegibles', 'Verificados', 'Pendientes'];
        rows = scopedMunis.map((m) => {
          const mid = Number(m.id);
          const locs = scopedLocs.filter((l) => Number(l.municipalityId) === mid);
          const coords = scopedTeam.filter((c) => c.role === 'coordinator' && ((c.municipalityIds || []).includes(mid) || Number(c.municipalityId) === mid));
          const coordIds = new Set(coords.map((c) => Number(c.id)));
          const lids = scopedTeam.filter((l) => l.role === 'leader' && (coordIds.has(Number(l.coordinatorId)) || (l.localities || []).some((loc) => Number(loc.municipalityId) === mid)));
          const mSups = scopedSupporters.filter((s) => Number(s.municipalityId) === mid);
          const ver = mSups.filter((s) => s.status === 'verified').length;
          const pen = mSups.filter((s) => s.status === 'pending').length;
          return [m.name, locs.length, coords.length, lids.length, ver + pen, ver, pen];
        });
      }

      const wantsCsv = reqFormat === 'csv' || (!reqFormat && String(req.headers.accept || '').includes('text/csv'));
      const stamp = new Date().toISOString().slice(0, 10);
      const exportFormat = wantsCsv ? 'csv' : 'xlsx';
      await logAudit(session, campaignId, {
        action: 'report_exported',
        entityType: 'report',
        summary: `Exportó reporte de ${scope} (${exportFormat.toUpperCase()})`,
        details: `${rows.length} ${rows.length === 1 ? 'fila' : 'filas'}`,
      });
      security.logEvent('sensitive_export', {
        userId: Number(session.user.id),
        role: session.user.role,
        campaignId,
        scope,
        format: exportFormat,
        rowCount: rows.length,
        status: 200,
      });

      if (wantsCsv) {
        const csvText = formatCsv(headers, rows);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="goventia-${scope}-${stamp}.csv"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(csvText);
        return;
      }

      const xlsxBuffer = buildXlsxBuffer({ sheetName, headers, rows });
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="goventia-${scope}-${stamp}.xlsx"`,
        'Content-Length': String(xlsxBuffer.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(xlsxBuffer);
      return;
    }

    return fail(res, 404, 'No encontramos esa acción.');
  }

  const server = createServer(async (req, res) => {
    res._redStartMs = performance.now();
    try {
      for (const [headerName, headerValue] of Object.entries(security.headers(req))) {
        res.setHeader(headerName, headerValue);
      }

      const methodCheck = security.checkMethod(req);
      if (methodCheck.blocked) {
        security.logEvent('method_blocked', { method: req.method, ip: security.getClientIp(req), status: methodCheck.status });
        return fail(res, methodCheck.status, methodCheck.message);
      }

      let url;
      try {
        url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      } catch {
        return fail(res, 400, 'Dirección de solicitud no válida.');
      }

      const httpsCheck = security.checkHttps(req, url);
      if (httpsCheck.blocked) {
        if (httpsCheck.redirect) {
          res.writeHead(httpsCheck.status, { Location: httpsCheck.redirect, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        return fail(res, httpsCheck.status, httpsCheck.message);
      }

      const tempBlock = security.checkIpTempBlock(req, url.pathname);
      if (tempBlock.blocked) {
        return sendJson(
          res,
          429,
          { error: `Actividad sospechosa detectada. Espera ${tempBlock.retryAfterSec} segundos.` },
          { 'Retry-After': String(tempBlock.retryAfterSec) },
        );
      }

      const botCheck = security.checkBot(req, url.pathname);
      if (botCheck.blocked) {
        const ip = security.getClientIp(req);
        security.logEvent('bot_blocked', { ip, path: url.pathname, status: botCheck.status });
        security.recordAttackStrike(ip, 'bot_blocked');
        return fail(res, botCheck.status, botCheck.message);
      }

      const wafCheck = security.checkUrlWaf(req, url);
      if (wafCheck.blocked) {
        const ip = security.getClientIp(req);
        security.logEvent('waf_url_blocked', { rule: wafCheck.rule, ip, path: url.pathname, status: wafCheck.status });
        security.recordAttackStrike(ip, 'waf_url_blocked');
        return fail(res, wafCheck.status, wafCheck.message);
      }

      const normalizedApiPath = normalizeRoutePath(url.pathname);
      const hasSessionCookie = Boolean(parseCookies(req.headers.cookie)[cookieName]);
      const eligibleForAuthIpPool = url.pathname.startsWith('/api/')
        && hasSessionCookie
        && normalizedApiPath !== '/api/health'
        && normalizedApiPath !== '/api/events'
        && normalizedApiPath !== '/api/login'
        && normalizedApiPath !== '/api/metrics/event';

      if (eligibleForAuthIpPool) {
        const authIpRate = security.checkAuthIpRateLimit(req, url.pathname);
        if (!authIpRate.allowed) {
          security.logEvent('rate_limit_exceeded', { ip: security.getClientIp(req), path: url.pathname, scope: 'auth_ip', status: 429 });
          return sendJson(
            res,
            429,
            { error: `Demasiadas solicitudes. Espera ${authIpRate.retryAfterSec} segundos.` },
            { 'Retry-After': String(authIpRate.retryAfterSec) },
          );
        }
      } else {
        const rateCheck = security.checkRateLimit(req, url.pathname);
        if (!rateCheck.allowed) {
          security.logEvent('rate_limit_exceeded', { ip: security.getClientIp(req), path: url.pathname, status: 429 });
          return sendJson(
            res,
            429,
            { error: `Demasiadas solicitudes. Espera ${rateCheck.retryAfterSec} segundos.` },
            { 'Retry-After': String(rateCheck.retryAfterSec) },
          );
        }
      }

      if (url.pathname.startsWith('/api/')) {
        const corsCheck = security.checkCors(req);
        for (const [k, v] of Object.entries(corsCheck.corsHeaders || {})) {
          res.setHeader(k, v);
        }
        if (!corsCheck.allowed) {
          const ip = security.getClientIp(req);
          security.logEvent('cors_blocked', { ip, path: url.pathname, method: req.method, status: corsCheck.status });
          security.recordAttackStrike(ip, 'cors_blocked');
          return fail(res, corsCheck.status, corsCheck.message);
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
          const hasBody = Number(req.headers['content-length'] || 0) > 0 || Boolean(req.headers['transfer-encoding']);
          if (hasBody && !String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
            return fail(res, 415, 'El cuerpo de la solicitud debe ser JSON (application/json).');
          }
        }
        let guardSession = null;
        if (!isPublicApiRoute(req.method, url.pathname)) {
          await ensureReady();
          guardSession = await getSession(req, { touchActivity: !isBackgroundSyncRequest(req, url) });
          if (eligibleForAuthIpPool && !guardSession) {
            const anonRate = security.checkRateLimit(req, url.pathname);
            if (!anonRate.allowed) {
              security.logEvent('rate_limit_exceeded', { ip: security.getClientIp(req), path: url.pathname, scope: 'invalid_cookie_fallback', status: 429 });
              return sendJson(
                res,
                429,
                { error: `Demasiadas solicitudes. Espera ${anonRate.retryAfterSec} segundos.` },
                { 'Retry-After': String(anonRate.retryAfterSec) },
              );
            }
          }
          const apiDecision = evaluateApiGuard({
            method: req.method,
            pathname: url.pathname,
            session: guardSession,
            csrfHeader: req.headers['x-csrf-token'],
            requireAdminMfa,
          });
          if (apiDecision.action === 'deny') {
            security.logEvent(apiDecision.event || 'api_denied', {
              userId: guardSession?.user?.id ? Number(guardSession.user.id) : null,
              role: guardSession?.user?.role || null,
              ip: security.getClientIp(req),
              path: url.pathname,
              method: req.method,
              status: apiDecision.status,
            });
            return fail(res, apiDecision.status, apiDecision.message);
          }
        } else if (eligibleForAuthIpPool && normalizedApiPath === '/api/state') {
          await ensureReady();
          guardSession = await getSession(req, { touchActivity: !isBackgroundSyncRequest(req, url) });
          if (!guardSession) {
            const anonRate = security.checkRateLimit(req, url.pathname);
            if (!anonRate.allowed) {
              security.logEvent('rate_limit_exceeded', { ip: security.getClientIp(req), path: url.pathname, scope: 'invalid_cookie_fallback', status: 429 });
              return sendJson(
                res,
                429,
                { error: `Demasiadas solicitudes. Espera ${anonRate.retryAfterSec} segundos.` },
                { 'Retry-After': String(anonRate.retryAfterSec) },
              );
            }
          }
        }
        const isCampaignScopedMutation = /^\/api\/(?:supporters|goals|team|witnesses|polling-stations)(?:\/|$)/.test(normalizedApiPath);
        const isMutatingStateRoute = req.method !== 'GET'
          && req.method !== 'HEAD'
          && !['/api/metrics/event', '/api/session/activity', '/api/supporters/lookup', '/api/login', '/api/logout', '/api/logout-all', '/api/auth/reauthenticate'].includes(normalizedApiPath);
        try {
          return await handleApi(req, res, url);
        } finally {
          if (isMutatingStateRoute && !requestFineInvalidated.has(req)) {
            const scopedCid = isCampaignScopedMutation && guardSession?.user?.campaign_id
              ? Number(guardSession.user.campaign_id)
              : null;
            invalidateStateCache(scopedCid);
          }
        }
      }

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(url.pathname);
      } catch {
        return fail(res, 400, 'Ruta no válida.');
      }
      const rawNormalized = normalize(decodedPath);
      if (rawNormalized.startsWith('..') || /(^|[/\\])\.\.([/\\]|$)/.test(decodedPath) || /(^|[/\\])\./.test(rawNormalized)) {
        return fail(res, 403, 'Ruta no permitida.');
      }

      const normalizedRoute = normalizeRoutePath(url.pathname);
      const isPublicRoute = isPublicAssetPath(normalizedRoute) || isPublicPagePath(normalizedRoute);
      const privateNoStoreHeaders = {
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        'Pragma': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin',
      };

      const sendProtectedAsset = async (assetName, statusCode, injectBase = false) => {
        if (!readFile) {
          res.writeHead(statusCode, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Red-Asset': `/${assetName}`,
            ...privateNoStoreHeaders,
          });
          res.end();
          return;
        }
        const resolvedPublicDir = resolve(publicDir);
        const targetFile = resolve(resolvedPublicDir, assetName);
        let body = await readFile(targetFile);
        if (assetName === 'index.html') {
          let html = patchInitialHtml(body.toString('utf8'), {
            pathname: url.pathname,
            searchParams: url.searchParams,
            cookieHeader: req.headers.cookie || '',
          });
          if (injectBase && !/<base\s/i.test(html)) {
            html = html.replace(/<head([^>]*)>/i, '<head$1>\n    <base href="/" />');
          }
          body = Buffer.from(html, 'utf8');
        }
        res.writeHead(statusCode, {
          'Content-Type': mime[extname(targetFile)] || 'text/html; charset=utf-8',
          ...(assetName === 'index.html' ? { Vary: 'Cookie' } : {}),
          ...privateNoStoreHeaders,
        });
        res.end(body);
      };

      if (!isPublicRoute) {
        await ensureReady();
        const pageSession = await getSession(req);
        let decision = evaluatePageGuard({
          pathname: url.pathname,
          searchParams: url.searchParams,
          session: pageSession,
        });
        if (decision.action === 'allow_spa' && decision.targetUserId && pageSession.user.role !== 'global_admin') {
          const target = await store.findUserById(decision.targetUserId);
          if (!target || !isSameCampaign(pageSession, target.campaign_id) || (pageSession.user.role === 'chief' && !TEAM_ROLES.has(target.role))) {
            decision = { action: 'forbidden', status: 403, event: 'url_tampering_attempt', ruleKey: decision.ruleKey };
          }
        }
        if (decision.action === 'redirect_login') {
          security.logEvent(decision.event || 'unauthenticated_route_redirect', {
            ip: security.getClientIp(req),
            path: normalizedRoute,
            status: 302,
          });
          res.writeHead(302, {
            Location: decision.location || '/?acceso=1',
            ...privateNoStoreHeaders,
          });
          res.end();
          return;
        }
        if (decision.action === 'forbidden') {
          security.logEvent(decision.event || 'forbidden_route', {
            userId: pageSession?.user?.id ? Number(pageSession.user.id) : null,
            role: pageSession?.user?.role || null,
            ip: security.getClientIp(req),
            path: normalizedRoute,
            status: 403,
          });
          return await sendProtectedAsset('403.html', 403);
        }
        if (decision.action === 'not_found') {
          return await sendProtectedAsset('404.html', 404);
        }
        const segments = normalizedRoute.split('/').filter(Boolean);
        return await sendProtectedAsset('index.html', 200, segments.length >= 2);
      }

      if (!readFile) return fail(res, 404, 'Ruta no encontrada.');
      const requested = rawNormalized.replace(/^[/\\]+/, '');
      const resolvedPublicDir = resolve(publicDir);
      const indexFile = resolve(resolvedPublicDir, 'index.html');
      const spaRoute = requested.replace(/[/\\]+$/, '').toLowerCase();
      const mappedPublicFile = PUBLIC_PAGE_FILES[normalizedRoute];
      const filePath = (!requested || spaRoute === 'acceso')
        ? indexFile
        : mappedPublicFile
          ? resolve(resolvedPublicDir, mappedPublicFile.slice(1))
          : resolve(resolvedPublicDir, requested);
      if (filePath !== resolvedPublicDir && !filePath.startsWith(resolvedPublicDir + sep)) {
        return fail(res, 403, 'Ruta no permitida.');
      }
      let servedPath = filePath;
      let statusCode = 200;
      let body;
      const readCachedStatic = async (targetPath) => {
        if (refCacheTtlMs > 0) {
          const hit = staticFileCache.get(targetPath);
          if (hit && hit.expiresAt > Date.now()) return hit.body;
        }
        const buf = await readFile(targetPath);
        if (refCacheTtlMs > 0) {
          setBoundedCache(staticFileCache, targetPath, { body: buf, expiresAt: Date.now() + refCacheTtlMs }, MAX_STATIC_CACHE_ENTRIES);
        }
        return buf;
      };
      try {
        body = await readCachedStatic(filePath);
      } catch {
        const notFoundFile = resolve(resolvedPublicDir, '404.html');
        servedPath = notFoundFile;
        body = await readCachedStatic(notFoundFile);
        statusCode = 404;
      }
      const ext = extname(servedPath);
      const isInitialHtml = statusCode === 200 && servedPath === indexFile;
      if (isInitialHtml) {
        body = Buffer.from(patchInitialHtml(body.toString('utf8'), {
          pathname: url.pathname,
          searchParams: url.searchParams,
          cookieHeader: req.headers.cookie || '',
        }), 'utf8');
      }
      const cacheControl = isInitialHtml
        ? 'no-store, no-cache, must-revalidate, private'
        : ['.jpg', '.jpeg', '.png', '.webp', '.svg', '.ico'].includes(ext)
          ? 'public, max-age=604800'
          : 'no-cache';
      res.writeHead(statusCode, {
        'Content-Type': mime[ext] || 'application/octet-stream',
        'Cache-Control': cacheControl,
        ...(isInitialHtml ? { Pragma: 'no-cache', Vary: 'Cookie' } : {}),
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin',
      });
      res.end(body);
    } catch (error) {
      const isExposed = Boolean(error && error.expose === true && Number.isInteger(error.status));
      const isTimeout = error?.name === 'TimeoutError';
      if (!res.headersSent) {
        if (isExposed) {
          sendJson(res, error.status, { error: error.message });
        } else if (isTimeout) {
          sendJson(res, 503, { error: 'El servicio tardó demasiado en responder. Inténtalo de nuevo.' });
        } else {
          sendJson(res, 500, { error: 'Ocurrió un error interno.' });
        }
      }
      if (!isExposed) {
        security.logEvent('internal_error', {
          path: String(req.url || '').split('?')[0],
          method: req.method,
          status: isTimeout ? 503 : 500,
          code: error?.code || error?.name || 'ERR_INTERNAL',
        });
        if (!quiet) {
          console.error(JSON.stringify({
            ts: new Date().toISOString(),
            level: 'error',
            event: 'internal_error',
            path: String(req.url || '').split('?')[0],
            method: req.method,
            code: error?.code || error?.name || 'ERR_INTERNAL',
            message: error instanceof Error ? error.message : String(error),
          }));
        }
      }
    }
  });

  try {
    if (typeof server.headersTimeout === 'number') server.headersTimeout = 15_000;
    if (typeof server.requestTimeout === 'number') server.requestTimeout = 30_000;
    if (typeof server.keepAliveTimeout === 'number') server.keepAliveTimeout = 5_000;
  } catch { /* ignore unsupported runtime timeout properties */ }

  return {
    server,
    db: store.db,
    backend: store.kind,
    ready,
    ensureReady,
    close: () => {
      if (sseHeartbeat) clearInterval(sseHeartbeat);
      security.close();
      for (const client of sseClients) {
        try { client.res.end(); } catch {}
      }
      sseClients.clear();
      return new Promise((resolve) => server.close(async () => {
        if (readyPromise) {
          try { await readyPromise; } catch { /* ignore bootstrap failure during shutdown */ }
        }
        await store.close();
        resolve();
      }));
    },
  };
}
