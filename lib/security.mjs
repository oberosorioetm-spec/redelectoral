const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const MAX_URL_LENGTH = 2048;

const SCANNER_PATH_RE = /^\/(?:wp-admin|wp-login\.php|xmlrpc\.php|phpmyadmin|pma|cgi-bin|actuator|vendor\/phpunit|boaform|shell|eval-stdin\.php|\.env|\.git|\.htaccess|\.DS_Store)(?:\/|$)/i;
const TRAVERSAL_OR_NULL_RE = /(?:%00|\0|\.\.%2f|%2e%2e|%252e|\.\.[/\\])/i;
const SQLI_URL_RE = /(?:\bunion\s+(?:all\s+)?select\b|\b(?:pg_sleep|sleep|benchmark|waitfor\s+delay|xp_cmdshell|information_schema)\b|'\s+or\s+['"]?\d+['"]?\s*=\s*['"]?\d+)/i;
const XSS_OR_JNDI_URL_RE = /(?:<\s*script\b|javascript\s*:|\bon(?:error|load|mouseover|focus)\s*=|<\s*iframe\b|<\s*svg\b[^>]*\bon|\$\{\s*jndi\s*:)/i;

const SQLI_PAYLOAD_RE = /(?:\bunion\s+(?:all\s+)?select\b|\b(?:pg_sleep|sleep|benchmark)\s*\(|\bwaitfor\s+delay\b|\bxp_cmdshell\b|\binformation_schema\b|'\s+or\s+['"]?\d+['"]?\s*=\s*['"]?\d+)/i;
const XSS_OR_JNDI_PAYLOAD_RE = /(?:<\s*script\b|javascript\s*:|\bon(?:error|load|mouseover|focus)\s*=|<\s*iframe\b|<\s*svg\b[^>]*\bon|\$\{\s*jndi\s*:|\0)/i;
const URL_FIELD_DANGER_RE = /(?:<\s*script\b|javascript\s*:|\$\{\s*jndi\s*:|\0)/i;

const BAD_BOT_UA_RE = /(?:sqlmap|nikto|nmap|masscan|zgrab|gobuster|dirbuster|wfuzz|ffuf|nuclei|acunetix|nessus|wpscan|hydra|havij|metasploit|burpsuite|dirb\/)/i;

const SKIP_PAYLOAD_KEYS = new Set([
  'password',
  'confirmPassword',
  'temporaryPassword',
  'currentPassword',
  'authToken',
]);
const URL_PAYLOAD_KEYS = new Set(['baseUrl', 'docParam']);

const HOST_VALID_RE = /^[a-z0-9.-]+(?::\d+)?$/i;

export function isLocalHost(hostHeader = '') {
  const host = String(hostHeader || '').trim().toLowerCase();
  if (!host) return false;
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host);
}

export function isRequestHttps(req) {
  if (req.socket?.encrypted) return true;
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (fwdProto === 'https') return true;
  const cfVisitor = String(req.headers['cf-visitor'] || '');
  if (cfVisitor.includes('"scheme":"https"') || cfVisitor.includes('"scheme": "https"')) return true;
  return false;
}

export function getClientIp(req) {
  const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cfIp) return cfIp;
  const fwdFor = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (fwdFor) return fwdFor;
  return req.socket?.remoteAddress || 'unknown';
}

export function buildSecurityHeaders(req, { enforceHttps = false } = {}) {
  const cspParts = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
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

function createWindowLimiter(maxHits, windowMs) {
  const buckets = new Map();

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
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success) return { ok: true };
    return { ok: false, message: 'La verificación antibots no pudo validarse. Inténtalo de nuevo.' };
  } catch {
    return { ok: false, message: 'No pudimos validar la verificación antibots en este momento.' };
  }
}

export function createSecurityGuard(options = {}) {
  const enforceHttps = options.enforceHttps ?? (
    process.env.FORCE_HTTPS === '1'
    || (
      (process.env.NODE_ENV === 'production' || Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME))
      && process.env.FORCE_HTTPS !== '0'
    )
  );
  const turnstileSecretKey = String(options.turnstileSecretKey ?? process.env.TURNSTILE_SECRET_KEY ?? '').trim();
  const fetchImpl = options.fetchImpl || fetch;

  const rl = options.rateLimits || {};
  const apiLimiter = createWindowLimiter(rl.apiMax ?? 120, rl.apiWindowMs ?? 60_000);
  const staticLimiter = createWindowLimiter(rl.staticMax ?? 300, rl.staticWindowMs ?? 60_000);
  const loginIpLimiter = createWindowLimiter(rl.loginFailMax ?? 10, rl.loginFailWindowMs ?? 900_000);
  const loginUserLimiter = createWindowLimiter(rl.loginFailMax ?? 10, rl.loginFailWindowMs ?? 900_000);

  const pruneTimer = setInterval(() => {
    apiLimiter.prune();
    staticLimiter.prune();
    loginIpLimiter.prune();
    loginUserLimiter.prune();
  }, 60_000);
  pruneTimer.unref?.();

  return {
    enforceHttps,
    turnstileEnabled: Boolean(turnstileSecretKey),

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
      if (isRequestHttps(req)) return { blocked: false };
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
      const ip = getClientIp(req);
      if (pathname.startsWith('/api/')) {
        return apiLimiter.check(ip, true);
      }
      return staticLimiter.check(ip, true);
    },

    checkLoginRateLimit(ip, username) {
      const userKey = `${ip}:${String(username || '').trim().toLowerCase()}`;
      const ipCheck = loginIpLimiter.check(ip, false);
      if (!ipCheck.allowed) return ipCheck;
      return loginUserLimiter.check(userKey, false);
    },

    recordLoginFailure(ip, username) {
      const userKey = `${ip}:${String(username || '').trim().toLowerCase()}`;
      loginIpLimiter.hit(ip);
      loginUserLimiter.hit(userKey);
    },

    clearLoginFailures(ip, username) {
      const userKey = `${ip}:${String(username || '').trim().toLowerCase()}`;
      loginUserLimiter.clear(userKey);
    },

    verifyTurnstile(token, ip) {
      if (!turnstileSecretKey) return Promise.resolve({ ok: true });
      return verifyTurnstileToken({ secretKey: turnstileSecretKey, token, ip, fetchImpl });
    },

    close() {
      clearInterval(pruneTimer);
    },
  };
}
