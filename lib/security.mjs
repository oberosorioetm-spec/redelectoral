import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const MAX_URL_LENGTH = 2048;

export function isAllowedHttpMethod(method) {
  return ALLOWED_METHODS.has(String(method || '').toUpperCase());
}

const SCANNER_PATH_RE = /^\/(?:wp-admin|wp-login\.php|xmlrpc\.php|phpmyadmin|pma|cgi-bin|actuator|vendor\/phpunit|boaform|shell|eval-stdin\.php|\.env|\.git|\.htaccess|\.DS_Store)(?:\/|$)/i;
const TRAVERSAL_OR_NULL_RE = /(?:%00|\0|\.\.%2f|%2e%2e|%252e|\.\.[/\\])/i;
const SQLI_URL_RE = /(?:\bunion\s+(?:all\s+)?select\b|\b(?:pg_sleep|sleep|benchmark|waitfor\s+delay|xp_cmdshell|information_schema)\b|'\s+or\s+['"]?\d+['"]?\s*=\s*['"]?\d+)/i;
const XSS_OR_JNDI_URL_RE = /(?:<\s*script\b|javascript\s*:|\bon(?:error|load|mouseover|focus)\s*=|<\s*iframe\b|<\s*svg\b[^>]*\bon|\$\{\s*jndi\s*:)/i;

const SQLI_PAYLOAD_RE = /(?:\bunion\s+(?:all\s+)?select\b|\b(?:pg_sleep|sleep|benchmark)\s*\(|\bwaitfor\s+delay\b|\bxp_cmdshell\b|\binformation_schema\b|'\s+or\s+['"]?\d+['"]?\s*=\s*['"]?\d+)/i;
const XSS_OR_JNDI_PAYLOAD_RE = /(?:<\s*script\b|javascript\s*:|\bon(?:error|load|mouseover|focus)\s*=|<\s*iframe\b|<\s*svg\b[^>]*\bon|\$\{\s*jndi\s*:|\0)/i;
const URL_FIELD_DANGER_RE = /(?:<\s*script\b|javascript\s*:|\$\{\s*jndi\s*:|\0)/i;

const BAD_BOT_UA_RE = /(?:sqlmap|nikto|nmap|masscan|zgrab|gobuster|dirbuster|wfuzz|ffuf|nuclei|acunetix|nessus|wpscan|hydra|havij|metasploit|burpsuite|dirb\/)/i;

export function isBadBotUserAgent(userAgent) {
  const ua = String(userAgent || '');
  return Boolean(ua && BAD_BOT_UA_RE.test(ua));
}

const SKIP_PAYLOAD_KEYS = new Set([
  'password',
  'confirmPassword',
  'temporaryPassword',
  'currentPassword',
  'authToken',
]);
const URL_PAYLOAD_KEYS = new Set(['baseUrl', 'docParam']);

const HOST_VALID_RE = /^[a-z0-9.-]+(?::\d+)?$/i;

function deriveEncryptionKey(keyMaterial) {
  return createHash('sha256').update(String(keyMaterial)).digest();
}

export function encryptSecret(plaintext, keyMaterial) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return null;
  const text = String(plaintext);
  if (!keyMaterial) return text;
  const key = deriveEncryptionKey(keyMaterial);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

function decryptWithKey(ivB64, tagB64, ctB64, keyMaterial) {
  const key = deriveEncryptionKey(keyMaterial);
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ctB64, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function decryptSecret(stored, keyMaterial, fallbackKeyMaterial = '') {
  if (stored === null || stored === undefined || stored === '') return null;
  const raw = String(stored);
  if (!raw.startsWith('enc:v1:')) return raw;
  if (!keyMaterial && !fallbackKeyMaterial) return null;
  const parts = raw.split(':');
  if (parts.length !== 5) return null;
  const [, , ivB64, tagB64, ctB64] = parts;
  if (keyMaterial) {
    try {
      return decryptWithKey(ivB64, tagB64, ctB64, keyMaterial);
    } catch { /* fall through to optional legacy key */ }
  }
  if (fallbackKeyMaterial && fallbackKeyMaterial !== keyMaterial) {
    try {
      return decryptWithKey(ivB64, tagB64, ctB64, fallbackKeyMaterial);
    } catch {
      return null;
    }
  }
  return null;
}

export function isLocalHost(hostHeader = '') {
  const host = String(hostHeader || '').trim().toLowerCase();
  if (!host) return false;
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host);
}

export function isRequestHttps(req, trustProxy = '0') {
  if (req.socket?.encrypted) return true;
  const mode = trustProxy === true ? '1' : (trustProxy === false ? '0' : String(trustProxy || '0').trim().toLowerCase());
  if (mode === '0' || mode === 'false' || !mode) return false;
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (fwdProto === 'https') return true;
  if (mode === 'cloudflare') {
    const cfVisitor = String(req.headers['cf-visitor'] || '').trim();
    if (cfVisitor) {
      try {
        const parsed = JSON.parse(cfVisitor);
        if (parsed?.scheme === 'https') return true;
      } catch { /* invalid header ignored */ }
    }
  }
  return false;
}

export function getClientIp(req, trustProxy = '0') {
  const mode = trustProxy === true ? '1' : (trustProxy === false ? '0' : String(trustProxy || '0').trim().toLowerCase());
  const remoteIp = req.socket?.remoteAddress || 'unknown';
  if (mode === '0' || mode === 'false' || !mode) return remoteIp;

  const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
  const fwdRaw = String(req.headers['x-forwarded-for'] || '');
  const fwdList = fwdRaw.split(',').map((s) => s.trim()).filter((ip) => isIP(ip) !== 0);

  if (mode === 'cloudflare') {
    if (cfIp && isIP(cfIp) !== 0) return cfIp;
    if (fwdList.length) return fwdList[fwdList.length - 1];
    return remoteIp;
  }

  // Generic reverse-proxy mode: trust proxy-appended rightmost valid IP only (never spoofable CF-Connecting-IP or leftmost XFF)
  if (fwdList.length) return fwdList[fwdList.length - 1];
  return remoteIp;
}

export function buildSecurityHeaders(req, { enforceHttps = false } = {}) {
  const cspParts = [
    "default-src 'self'",
    "script-src 'self'",
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'none'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ];
  if (enforceHttps) cspParts.push('upgrade-insecure-requests');

  const headers = {
    'Content-Security-Policy': cspParts.join('; '),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-DNS-Prefetch-Control': 'off',
    'X-Permitted-Cross-Domain-Policies': 'none',
  };

  if (enforceHttps || isRequestHttps(req)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains; preload';
  }
  return headers;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function inspectUrlWaf(rawUrl = '', pathname = '', search = '') {
  if (rawUrl.length > MAX_URL_LENGTH) {
    return { blocked: true, status: 414, rule: 'url_length', message: 'La dirección solicitada es demasiado larga.' };
  }

  const decodedPath = safeDecode(pathname);
  const decodedSearch = safeDecode(search);
  const combinedRaw = `${rawUrl}`;
  const combinedDecoded = `${decodedPath}${decodedSearch}`;

  if (SCANNER_PATH_RE.test(pathname) || SCANNER_PATH_RE.test(decodedPath)) {
    return { blocked: true, status: 403, rule: 'scanner_path', message: 'Solicitud bloqueada por el firewall de aplicación (WAF).' };
  }
  if (TRAVERSAL_OR_NULL_RE.test(combinedRaw) || TRAVERSAL_OR_NULL_RE.test(combinedDecoded)) {
    return { blocked: true, status: 403, rule: 'traversal_or_null', message: 'Solicitud bloqueada por el firewall de aplicación (WAF).' };
  }
  if (SQLI_URL_RE.test(decodedSearch) || SQLI_URL_RE.test(search)) {
    return { blocked: true, status: 403, rule: 'sqli_url', message: 'Solicitud bloqueada por el firewall de aplicación (WAF).' };
  }
  if (XSS_OR_JNDI_URL_RE.test(combinedRaw) || XSS_OR_JNDI_URL_RE.test(combinedDecoded)) {
    return { blocked: true, status: 403, rule: 'xss_or_jndi_url', message: 'Solicitud bloqueada por el firewall de aplicación (WAF).' };
  }

  return { blocked: false };
}

function scanValue(value, key, depth) {
  if (depth > 8 || value === null || value === undefined) return null;
  if (typeof value === 'string') {
    if (SKIP_PAYLOAD_KEYS.has(key)) return null;
    if (URL_PAYLOAD_KEYS.has(key)) {
      return URL_FIELD_DANGER_RE.test(value) ? 'url_field_danger' : null;
    }
    if (XSS_OR_JNDI_PAYLOAD_RE.test(value)) return 'xss_or_jndi_payload';
    if (SQLI_PAYLOAD_RE.test(value)) return 'sqli_payload';
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = scanValue(item, key, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const hit = scanValue(v, k, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export function inspectPayloadWaf(payload) {
  const rule = scanValue(payload, '', 0);
  if (rule) {
    return { blocked: true, status: 403, rule, message: 'Solicitud bloqueada por el firewall de aplicación (WAF).' };
  }
  return { blocked: false };
}

function createWindowLimiter(maxHits, windowMs, maxKeys = 50_000) {
  const buckets = new Map();
  let lastSweepAt = 0;

  const evictIfNeeded = (now = Date.now()) => {
    if (buckets.size < maxKeys) return;
    if (now - lastSweepAt >= 10_000) {
      lastSweepAt = now;
      const cutoff = now - windowMs;
      for (const [key, list] of buckets.entries()) {
        if (!list.length || list[list.length - 1] <= cutoff) {
          buckets.delete(key);
        }
      }
    }
    while (buckets.size >= maxKeys) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  const check = (key, record = true) => {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = buckets.get(key) || [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length >= maxHits) {
      buckets.set(key, active);
      const oldest = active[0] || now;
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
      };
    }
    if (record) {
      if (!buckets.has(key)) evictIfNeeded(now);
      active.push(now);
      buckets.set(key, active);
    } else if (active.length) {
      buckets.set(key, active);
    } else {
      buckets.delete(key);
    }
    return { allowed: true, retryAfterSec: 0 };
  };

  const hit = (key) => {
    const now = Date.now();
    const cutoff = now - windowMs;
    if (!buckets.has(key)) evictIfNeeded(now);
    const active = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    active.push(now);
    buckets.set(key, active);
  };

  const clear = (key) => {
    buckets.delete(key);
  };

  const prune = () => {
    const cutoff = Date.now() - windowMs;
    for (const [key, list] of buckets.entries()) {
      const active = list.filter((ts) => ts > cutoff);
      if (active.length) buckets.set(key, active);
      else buckets.delete(key);
    }
  };

  return { check, hit, clear, prune, size: () => buckets.size };
}

function checkDualWindow(shortLimiter, longLimiter, key) {
  const shortCheck = shortLimiter.check(key, false);
  if (!shortCheck.allowed) return shortCheck;
  const longCheck = longLimiter.check(key, false);
  if (!longCheck.allowed) return longCheck;
  shortLimiter.hit(key);
  longLimiter.hit(key);
  return { allowed: true, retryAfterSec: 0 };
}

async function verifyTurnstileToken({ secretKey, token, ip, fetchImpl = fetch }) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) return { ok: false, message: 'Completa la verificación antibots para continuar.' };
  try {
    const body = new URLSearchParams({
      secret: secretKey,
      response: cleanToken,
      ...(ip && ip !== 'unknown' ? { remoteip: ip } : {}),
    });
    const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success) return { ok: true };
    return { ok: false, message: 'La verificación antibots no pudo validarse. Inténtalo de nuevo.' };
  } catch {
    return { ok: false, message: 'No pudimos validar la verificación antibots en este momento.' };
  }
}

const SENSITIVE_META_KEY_RE = /pass|token|secret|cookie|auth|key/i;

function sanitizeMeta(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 200 ? `${value.slice(0, 200)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeMeta(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_META_KEY_RE.test(k)) {
        out[k] = '[redacted]';
      } else {
        out[k] = sanitizeMeta(v, depth + 1);
      }
    }
    return out;
  }
  return String(value).slice(0, 120);
}

function parseAllowedOrigins(raw) {
  const set = new Set();
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  for (const entry of list) {
    const trimmed = String(entry || '').trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        set.add(parsed.origin);
      }
    } catch { /* ignore invalid origin entry */ }
  }
  return set;
}

export function createSecurityGuard(options = {}) {
  const env = (options.env && typeof options.env === 'object')
    ? options.env
    : ((typeof process !== 'undefined' && process?.env) ? process.env : {});
  const enforceHttps = options.enforceHttps ?? (
    env.FORCE_HTTPS === '1'
    || (
      (env.NODE_ENV === 'production' || Boolean(env.RAILWAY_ENVIRONMENT || env.FLY_APP_NAME))
      && env.FORCE_HTTPS !== '0'
    )
  );
  const trustProxy = options.trustProxy ?? env.TRUST_PROXY ?? (
    (env.RAILWAY_ENVIRONMENT || env.FLY_APP_NAME) ? '1' : '0'
  );
  const quiet = Boolean(options.quiet);
  const turnstileSecretKey = String(options.turnstileSecretKey ?? env.TURNSTILE_SECRET_KEY ?? '').trim();
  const fetchImpl = options.fetchImpl || fetch;
  const enablePruneTimer = options.enablePruneTimer !== false;
  const allowedOrigins = parseAllowedOrigins(options.allowedOrigins ?? env.ALLOWED_ORIGINS ?? '');

  const rl = options.rateLimits || {};
  const maxKeys = rl.maxKeys ?? (Number(env.RATE_LIMIT_MAX_KEYS) || 120_000);
  const apiLimiter = createWindowLimiter(rl.apiMax ?? 120, rl.apiWindowMs ?? 60_000, maxKeys);
  const authIpApiLimiter = createWindowLimiter(rl.authIpApiMax ?? Math.max(600, rl.apiMax ?? 120), rl.apiWindowMs ?? 60_000, maxKeys);
  const userApiLimiter = createWindowLimiter(rl.userApiMax ?? 180, rl.userApiWindowMs ?? 60_000, maxKeys);
  const staticLimiter = createWindowLimiter(rl.staticMax ?? 300, rl.staticWindowMs ?? 60_000, maxKeys);
  const loginIpLimiter = createWindowLimiter(rl.loginFailMax ?? 10, rl.loginFailWindowMs ?? 900_000, maxKeys);
  const loginUserLimiter = createWindowLimiter(rl.loginFailMax ?? 10, rl.loginFailWindowMs ?? 900_000, maxKeys);
  const loginOnlyUserLimiter = createWindowLimiter(rl.loginUsernameMax ?? 15, rl.loginFailWindowMs ?? 900_000, maxKeys);
  const lookupLimiter = createWindowLimiter(rl.lookupMax ?? 20, rl.lookupWindowMs ?? 60_000, maxKeys);
  const lookupHourlyLimiter = createWindowLimiter(rl.lookupHourlyMax ?? 120, rl.lookupHourlyWindowMs ?? 3_600_000, maxKeys);
  const passwordOpLimiter = createWindowLimiter(rl.passwordOpMax ?? 10, rl.passwordOpWindowMs ?? 900_000, maxKeys);
  const passwordOpHourlyLimiter = createWindowLimiter(rl.passwordOpHourlyMax ?? 25, rl.passwordOpHourlyWindowMs ?? 3_600_000, maxKeys);
  const supporterWriteLimiter = createWindowLimiter(rl.supporterWriteMax ?? 40, rl.supporterWriteWindowMs ?? 60_000, maxKeys);
  const supporterWriteHourlyLimiter = createWindowLimiter(rl.supporterWriteHourlyMax ?? 300, rl.supporterWriteHourlyWindowMs ?? 3_600_000, maxKeys);
  const exportLimiter = createWindowLimiter(rl.exportMax ?? 10, rl.exportWindowMs ?? 60_000, maxKeys);
  const exportHourlyLimiter = createWindowLimiter(rl.exportHourlyMax ?? 40, rl.exportHourlyWindowMs ?? 3_600_000, maxKeys);
  const adminWriteLimiter = createWindowLimiter(rl.adminWriteMax ?? 30, rl.adminWriteWindowMs ?? 60_000, maxKeys);
  const adminWriteHourlyLimiter = createWindowLimiter(rl.adminWriteHourlyMax ?? 200, rl.adminWriteHourlyWindowMs ?? 3_600_000, maxKeys);
  const mutationLoopLimiter = createWindowLimiter(rl.mutationLoopMax ?? 12, rl.mutationLoopWindowMs ?? 10_000, maxKeys);
  const externalApiDailyLimiter = createWindowLimiter(rl.externalApiDailyMax ?? (Number(env.API_LOOKUP_DAILY_MAX) || 2000), rl.externalApiDailyWindowMs ?? 86_400_000, 16);
  const attackStrikeMax = rl.attackStrikeMax ?? 15;
  const attackStrikeWindowMs = rl.attackStrikeWindowMs ?? 300_000;
  const tempBlockMs = rl.tempBlockMs ?? 600_000;
  const attackStrikeLimiter = createWindowLimiter(attackStrikeMax, attackStrikeWindowMs, maxKeys);
  const tempBlockedIps = new Map();

  const maxSecurityEvents = 200;
  const securityEvents = [];
  const securityCounts = new Map();

  const pruneTempBlocks = () => {
    const now = Date.now();
    for (const [ip, expiresAt] of tempBlockedIps.entries()) {
      if (expiresAt <= now) tempBlockedIps.delete(ip);
    }
  };

  const recordSecurityEvent = (event, meta = {}, level = 'warn') => {
    const safeMeta = sanitizeMeta(meta);
    const entry = {
      ts: new Date().toISOString(),
      level,
      event: String(event || 'security_event'),
      ...(safeMeta && typeof safeMeta === 'object' ? safeMeta : {}),
    };
    securityEvents.push(entry);
    if (securityEvents.length > maxSecurityEvents) {
      securityEvents.splice(0, securityEvents.length - maxSecurityEvents);
    }
    securityCounts.set(entry.event, (securityCounts.get(entry.event) || 0) + 1);
    if (!quiet) {
      console.warn(JSON.stringify(entry));
    }
  };

  const pruneTimer = enablePruneTimer
    ? setInterval(() => {
        apiLimiter.prune();
        authIpApiLimiter.prune();
        userApiLimiter.prune();
        staticLimiter.prune();
        loginIpLimiter.prune();
        loginUserLimiter.prune();
        loginOnlyUserLimiter.prune();
        lookupLimiter.prune();
        lookupHourlyLimiter.prune();
        passwordOpLimiter.prune();
        passwordOpHourlyLimiter.prune();
        supporterWriteLimiter.prune();
        supporterWriteHourlyLimiter.prune();
        exportLimiter.prune();
        exportHourlyLimiter.prune();
        adminWriteLimiter.prune();
        adminWriteHourlyLimiter.prune();
        mutationLoopLimiter.prune();
        externalApiDailyLimiter.prune();
        attackStrikeLimiter.prune();
        pruneTempBlocks();
      }, 60_000)
    : null;
  pruneTimer?.unref?.();

  return {
    enforceHttps,
    trustProxy,
    turnstileEnabled: Boolean(turnstileSecretKey),

    getClientIp(req) {
      return getClientIp(req, trustProxy);
    },

    logEvent(event, meta = {}) {
      recordSecurityEvent(event, meta, 'warn');
    },

    getSecuritySummary({ limit = 50 } = {}) {
      pruneTempBlocks();
      const maxItems = Math.max(1, Math.min(maxSecurityEvents, Number(limit) || 50));
      const now = Date.now();
      return {
        countsByEvent: Object.fromEntries(securityCounts.entries()),
        recentEvents: securityEvents.slice(-maxItems).reverse(),
        activeTempBlocks: [...tempBlockedIps.entries()].map(([ip, expiresAt]) => ({
          ip,
          retryAfterSec: Math.max(1, Math.ceil((expiresAt - now) / 1000)),
        })),
      };
    },

    checkIpTempBlock(req, pathname = '') {
      if (pathname === '/api/health') return { blocked: false, retryAfterSec: 0 };
      const ip = getClientIp(req, trustProxy);
      if (!ip || ip === 'unknown') return { blocked: false, retryAfterSec: 0 };
      const expiresAt = tempBlockedIps.get(ip);
      if (!expiresAt) return { blocked: false, retryAfterSec: 0 };
      const now = Date.now();
      if (expiresAt <= now) {
        tempBlockedIps.delete(ip);
        return { blocked: false, retryAfterSec: 0 };
      }
      return {
        blocked: true,
        retryAfterSec: Math.max(1, Math.ceil((expiresAt - now) / 1000)),
      };
    },

    recordAttackStrike(ip, reason = 'suspicious') {
      if (!ip || ip === 'unknown') return false;
      const result = attackStrikeLimiter.check(ip, true);
      if (!result.allowed) {
        if (tempBlockedIps.size >= maxKeys) {
          pruneTempBlocks();
          if (tempBlockedIps.size >= maxKeys) {
            const oldestKey = tempBlockedIps.keys().next().value;
            if (oldestKey !== undefined) tempBlockedIps.delete(oldestKey);
          }
        }
        const alreadyBlocked = (tempBlockedIps.get(ip) || 0) > Date.now();
        tempBlockedIps.set(ip, Date.now() + tempBlockMs);
        if (!alreadyBlocked) {
          recordSecurityEvent('temp_ip_blocked', {
            ip,
            reason,
            durationSec: Math.ceil(tempBlockMs / 1000),
            status: 429,
          }, 'warn');
        }
        return true;
      }
      return false;
    },

    checkCors(req) {
      const rawOrigin = String(req.headers.origin || '').trim();
      if (!rawOrigin) {
        return { allowed: true, corsHeaders: {} };
      }
      let originUrl;
      try {
        originUrl = new URL(rawOrigin);
      } catch {
        return {
          allowed: false,
          status: 403,
          message: 'Origen de solicitud no permitido.',
          corsHeaders: { Vary: 'Origin' },
        };
      }
      const sameOrigin = Boolean(req.headers.host) && originUrl.host === req.headers.host;
      if (sameOrigin) {
        return { allowed: true, corsHeaders: { Vary: 'Origin' } };
      }
      if (allowedOrigins.has(originUrl.origin)) {
        return {
          allowed: true,
          corsHeaders: {
            'Access-Control-Allow-Origin': originUrl.origin,
            'Access-Control-Allow-Credentials': 'true',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-CSRF-Token',
            Vary: 'Origin',
          },
        };
      }
      const method = String(req.method || 'GET').toUpperCase();
      if (method === 'OPTIONS' || (method !== 'GET' && method !== 'HEAD')) {
        return {
          allowed: false,
          status: 403,
          message: 'Origen de solicitud no permitido.',
          corsHeaders: { Vary: 'Origin' },
        };
      }
      return { allowed: true, corsHeaders: { Vary: 'Origin' } };
    },

    headers(req) {
      return buildSecurityHeaders(req, { enforceHttps });
    },

    checkMethod(req) {
      if (!ALLOWED_METHODS.has(String(req.method || '').toUpperCase())) {
        return { blocked: true, status: 405, message: 'Método HTTP no permitido.' };
      }
      return { blocked: false };
    },

    checkHttps(req, url) {
      if (!enforceHttps) return { blocked: false };
      if (url.pathname === '/api/health') return { blocked: false };
      const host = String(req.headers.host || '').trim();
      if (isLocalHost(host)) return { blocked: false };
      if (isRequestHttps(req, trustProxy)) return { blocked: false };
      if (!HOST_VALID_RE.test(host)) {
        return { blocked: true, status: 400, message: 'Host no válido.' };
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        return { blocked: true, redirect: `https://${host}${req.url}`, status: 308 };
      }
      return { blocked: true, status: 426, message: 'Se requiere conexión HTTPS segura.' };
    },

    checkBot(req, pathname) {
      if (pathname === '/api/health') return { blocked: false };
      const ua = String(req.headers['user-agent'] || '');
      if (ua && BAD_BOT_UA_RE.test(ua)) {
        return { blocked: true, status: 403, message: 'Acceso bloqueado por protección antibots.' };
      }
      return { blocked: false };
    },

    checkUrlWaf(req, url) {
      return inspectUrlWaf(String(req.url || ''), url.pathname, url.search);
    },

    checkPayloadWaf(payload) {
      return inspectPayloadWaf(payload);
    },

    checkRateLimit(req, pathname) {
      if (pathname === '/api/health' || pathname === '/api/events') {
        return { allowed: true, retryAfterSec: 0 };
      }
      const ip = getClientIp(req, trustProxy);
      if (pathname.startsWith('/api/')) {
        return apiLimiter.check(ip, true);
      }
      return staticLimiter.check(ip, true);
    },

    checkAuthIpRateLimit(req, pathname) {
      if (pathname === '/api/health' || pathname === '/api/events') {
        return { allowed: true, retryAfterSec: 0 };
      }
      const ip = getClientIp(req, trustProxy);
      return authIpApiLimiter.check(ip, true);
    },

    checkUserRateLimit(userId) {
      if (!userId) return { allowed: true, retryAfterSec: 0 };
      return userApiLimiter.check(`user:${Number(userId)}`, true);
    },

    checkLookupRateLimit(userId) {
      return checkDualWindow(lookupLimiter, lookupHourlyLimiter, `user:${Number(userId)}`);
    },

    checkPasswordOpRateLimit(userId, ip = '') {
      const key = userId ? `user:${Number(userId)}` : `ip:${String(ip || 'unknown')}`;
      return checkDualWindow(passwordOpLimiter, passwordOpHourlyLimiter, key);
    },

    checkSupporterWriteRateLimit(userId) {
      return checkDualWindow(supporterWriteLimiter, supporterWriteHourlyLimiter, `user:${Number(userId)}`);
    },

    checkExportRateLimit(userId) {
      return checkDualWindow(exportLimiter, exportHourlyLimiter, `user:${Number(userId)}`);
    },

    checkAdminWriteRateLimit(userId) {
      return checkDualWindow(adminWriteLimiter, adminWriteHourlyLimiter, `user:${Number(userId)}`);
    },

    checkMutationLoop(actorKey, signature) {
      if (!actorKey || !signature) return { allowed: true, retryAfterSec: 0 };
      return mutationLoopLimiter.check(`${actorKey}:${signature}`, true);
    },

    checkExternalApiDailyBudget() {
      return externalApiDailyLimiter.check('global_external_api', true);
    },

    checkLoginRateLimit(ip, username) {
      const cleanUser = String(username || '').trim().toLowerCase();
      const userKey = `${ip}:${cleanUser}`;
      const ipCheck = loginIpLimiter.check(ip, false);
      if (!ipCheck.allowed) return ipCheck;
      const pairCheck = loginUserLimiter.check(userKey, false);
      if (!pairCheck.allowed) return pairCheck;
      if (cleanUser) {
        return loginOnlyUserLimiter.check(cleanUser, false);
      }
      return { allowed: true, retryAfterSec: 0 };
    },

    recordLoginFailure(ip, username) {
      const cleanUser = String(username || '').trim().toLowerCase();
      const userKey = `${ip}:${cleanUser}`;
      loginIpLimiter.hit(ip);
      loginUserLimiter.hit(userKey);
      if (cleanUser) loginOnlyUserLimiter.hit(cleanUser);
    },

    clearLoginFailures(ip, username) {
      const cleanUser = String(username || '').trim().toLowerCase();
      const userKey = `${ip}:${cleanUser}`;
      loginUserLimiter.clear(userKey);
      if (cleanUser) loginOnlyUserLimiter.clear(cleanUser);
    },

    verifyTurnstile(token, ip) {
      if (!turnstileSecretKey) return Promise.resolve({ ok: true });
      return verifyTurnstileToken({ secretKey: turnstileSecretKey, token, ip, fetchImpl });
    },

    close() {
      if (pruneTimer) clearInterval(pruneTimer);
    },
  };
}
