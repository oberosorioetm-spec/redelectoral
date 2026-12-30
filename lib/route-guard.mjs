export const ALL_ROLES = Object.freeze([
  'global_admin',
  'candidate',
  'chief',
  'coordinator',
  'leader',
  'witness',
]);

export const PUBLIC_PAGE_PATHS = Object.freeze(new Set([
  '/',
  '/index.html',
  '/acceso',
  '/privacidad',
  '/privacidad.html',
  '/terminos',
  '/terminos.html',
  '/404.html',
  '/403.html',
]));

export const PUBLIC_PAGE_FILES = Object.freeze({
  '/privacidad': '/privacidad.html',
  '/privacidad.html': '/privacidad.html',
  '/terminos': '/terminos.html',
  '/terminos.html': '/terminos.html',
});

export const PUBLIC_ASSET_PATHS = Object.freeze(new Set([
  '/styles.css',
  '/welcome.css',
  '/legal.css',
  '/app.js',
  '/colombia.js',
  '/colombia-info.json',
  '/site.js',
  '/favicon.svg',
  '/goventia-logo-horizontal.png',
  '/goventia-logo-vertical.png',
  '/goventia-mark.png',
  '/og-image.jpg',
  '/robots.txt',
  '/sitemap.xml',
]));

export const PUBLIC_API_ROUTES = Object.freeze(new Set([
  'GET /api/health',
  'GET /api/state',
  'POST /api/login',
  'POST /api/metrics/event',
]));

const PASSWORD_CHANGE_ALLOWED_APIS = new Set([
  'POST /api/change-password',
  'POST /api/logout',
  'POST /api/logout-all',
  'GET /api/session/check',
  'POST /api/session/activity',
]);

const MFA_ENROLL_ALLOWED_APIS = new Set([
  'POST /api/mfa/setup',
  'POST /api/mfa/enable',
  'POST /api/logout',
  'POST /api/logout-all',
  'GET /api/state',
  'GET /api/session/check',
  'POST /api/session/activity',
]);

const GLOBAL_ADMIN_ONLY_API_PREFIXES = ['/api/admin/', '/api/metrics/summary'];

export const PRIVATE_ROUTE_RULES = Object.freeze([
  { key: 'admin', prefix: '/admin', roles: Object.freeze(['global_admin']) },
  { key: 'configuracion', prefix: '/configuracion', roles: Object.freeze(['global_admin']) },
  { key: 'usuarios', prefix: '/usuarios', roles: Object.freeze(['global_admin', 'candidate', 'chief']) },
  { key: 'equipo', prefix: '/equipo', roles: Object.freeze(['global_admin', 'candidate', 'chief']) },
  { key: 'auditoria', prefix: '/auditoria', roles: Object.freeze(['global_admin', 'candidate', 'chief']) },
  { key: 'reportes', prefix: '/reportes', roles: Object.freeze(['global_admin', 'candidate', 'chief', 'coordinator']) },
  { key: 'estadisticas', prefix: '/estadisticas', roles: Object.freeze(['global_admin', 'candidate', 'chief', 'coordinator']) },
  { key: 'territorios', prefix: '/territorios', roles: Object.freeze(['candidate', 'chief', 'coordinator', 'leader']) },
  { key: 'metas', prefix: '/metas', roles: Object.freeze(['candidate', 'chief', 'coordinator', 'leader']) },
  { key: 'simpatizantes', prefix: '/simpatizantes', roles: Object.freeze(['candidate', 'chief', 'coordinator', 'leader']) },
  { key: 'testigos', prefix: '/testigos', roles: Object.freeze(['candidate', 'chief', 'coordinator', 'witness']) },
  { key: 'barrido', prefix: '/barrido', roles: Object.freeze(['candidate', 'chief', 'coordinator', 'leader', 'witness']) },
  { key: 'dashboard', prefix: '/dashboard', roles: ALL_ROLES },
  { key: 'perfil', prefix: '/perfil', roles: ALL_ROLES },
]);

export function normalizeRoutePath(pathname = '/') {
  let raw = String(pathname || '/');
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return '/__invalid__';
  }
  if (!raw.startsWith('/')) raw = `/${raw}`;
  const collapsed = raw.replace(/\/{2,}/g, '/');
  const trimmed = collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
  return trimmed.toLowerCase() || '/';
}

export function isPublicAssetPath(pathname) {
  return PUBLIC_ASSET_PATHS.has(normalizeRoutePath(pathname));
}

export function isPublicPagePath(pathname) {
  return PUBLIC_PAGE_PATHS.has(normalizeRoutePath(pathname));
}

export function isPublicApiRoute(method, pathname) {
  const m = String(method || 'GET').toUpperCase();
  const p = normalizeRoutePath(pathname);
  return PUBLIC_API_ROUTES.has(`${m} ${p}`);
}

export function matchPrivateRoute(pathname) {
  const normalized = normalizeRoutePath(pathname);
  for (const rule of PRIVATE_ROUTE_RULES) {
    if (normalized === rule.prefix || normalized.startsWith(`${rule.prefix}/`)) {
      const rest = normalized.slice(rule.prefix.length).replace(/^\/+/, '');
      return { rule, rest };
    }
  }
  return null;
}

export function evaluateApiGuard({ method, pathname, session, csrfHeader, requireAdminMfa = false }) {
  const m = String(method || 'GET').toUpperCase();
  const p = normalizeRoutePath(pathname);
  const routeKey = `${m} ${p}`;

  if (PUBLIC_API_ROUTES.has(routeKey)) {
    return { action: 'allow' };
  }

  if (!session) {
    return {
      action: 'deny',
      status: 401,
      event: 'unauthorized_access',
      message: 'Inicia sesión para continuar.',
    };
  }

  if (session.user?.must_change_password && !PASSWORD_CHANGE_ALLOWED_APIS.has(routeKey)) {
    return {
      action: 'deny',
      status: 428,
      event: 'password_change_required',
      message: 'Cambia tu contraseña temporal para continuar.',
    };
  }

  if (
    requireAdminMfa
    && session.user?.role === 'global_admin'
    && !session.user?.mfa_enabled
    && !MFA_ENROLL_ALLOWED_APIS.has(routeKey)
    && m !== 'GET'
    && m !== 'HEAD'
  ) {
    return {
      action: 'deny',
      status: 428,
      event: 'mfa_enrollment_required',
      message: 'La cuenta de administración requiere activar MFA para continuar.',
    };
  }

  if (
    GLOBAL_ADMIN_ONLY_API_PREFIXES.some((prefix) => p === prefix.replace(/\/$/, '') || p.startsWith(prefix))
    && session.user?.role !== 'global_admin'
  ) {
    return {
      action: 'deny',
      status: 403,
      event: 'forbidden_role',
      message: 'Tu cuenta no tiene permiso para esta acción.',
    };
  }

  const isMutation = m !== 'GET' && m !== 'HEAD';
  if (isMutation && routeKey !== 'POST /api/change-password' && csrfHeader !== session.csrf) {
    return {
      action: 'deny',
      status: 403,
      event: 'csrf_failed',
      message: 'Actualiza la página e inténtalo de nuevo.',
    };
  }

  return { action: 'allow' };
}

function parsePositiveId(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export function evaluatePageGuard({ pathname, searchParams = null, session }) {
  const normalized = normalizeRoutePath(pathname);
  if (isPublicAssetPath(normalized) || isPublicPagePath(normalized)) {
    return { action: 'public' };
  }

  if (!session) {
    return {
      action: 'redirect_login',
      status: 302,
      location: '/?acceso=1',
      event: 'unauthenticated_route_redirect',
    };
  }

  if (session.user?.must_change_password) {
    return {
      action: 'redirect_login',
      status: 302,
      location: '/?acceso=1',
      event: 'password_change_route_redirect',
    };
  }

  const matched = matchPrivateRoute(normalized);
  if (!matched) {
    return { action: 'not_found', status: 404 };
  }

  const { rule, rest } = matched;
  const role = String(session.user?.role || '');
  const userId = Number(session.user?.id || 0);
  const campaignId = session.user?.campaign_id ? Number(session.user.campaign_id) : null;

  if (!rule.roles.includes(role)) {
    return {
      action: 'forbidden',
      status: 403,
      event: 'forbidden_route',
      ruleKey: rule.key,
    };
  }

  // URL tampering checks: query campaignId / campaign_id
  if (searchParams) {
    for (const key of ['campaignId', 'campaign_id']) {
      const val = searchParams.get(key);
      if (val !== null && String(val).trim() !== '' && role !== 'global_admin') {
        const parsed = parsePositiveId(val);
        if (!parsed || !campaignId || parsed !== campaignId) {
          return {
            action: 'forbidden',
            status: 403,
            event: 'url_tampering_attempt',
            ruleKey: rule.key,
          };
        }
      }
    }

    for (const key of ['userId', 'user_id', 'accountId']) {
      const val = searchParams.get(key);
      if (val !== null && String(val).trim() !== '') {
        const parsed = parsePositiveId(val);
        const canQueryOthers = rule.key !== 'perfil' && ['global_admin', 'candidate', 'chief'].includes(role);
        if (!parsed || (parsed !== userId && !canQueryOthers)) {
          return {
            action: 'forbidden',
            status: 403,
            event: 'url_tampering_attempt',
            ruleKey: rule.key,
          };
        }
      }
    }
  }

  let targetUserId = null;
  if (rest) {
    const firstSeg = rest.split('/')[0];
    const segId = parsePositiveId(firstSeg);
    if (rule.key === 'perfil' && segId !== null && segId !== userId && role !== 'global_admin') {
      return {
        action: 'forbidden',
        status: 403,
        event: 'url_tampering_attempt',
        ruleKey: rule.key,
      };
    }
    if ((rule.key === 'usuarios' || rule.key === 'equipo') && segId !== null) {
      targetUserId = segId;
    }
  }

  return {
    action: 'allow_spa',
    ruleKey: rule.key,
    targetUserId,
  };
}

export function hasSessionCookie(cookieHeader = '') {
  return /(?:^|;\s*)red_session=[^;\s]+/.test(String(cookieHeader || ''));
}

export function resolveInitialBodyTag({ pathname = '/', searchParams = null, cookieHeader = '' } = {}) {
  const norm = normalizeRoutePath(pathname);
  if (hasSessionCookie(cookieHeader)) {
    return '<body class="boot-pending">';
  }
  const isAcceso = norm === '/acceso' || Boolean(searchParams && searchParams.has('acceso'));
  if (isAcceso) {
    return '<body class="auth-active boot-pending" data-no-session="1">';
  }
  return '<body class="welcome-active boot-pending" data-no-session="1">';
}

export function patchInitialHtml(html, opts = {}) {
  return String(html || '').replace(/<body(?:\s+class="boot-pending")?>/i, () => resolveInitialBodyTag(opts));
}
