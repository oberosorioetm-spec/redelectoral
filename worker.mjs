import { handleAsNodeRequest } from 'cloudflare:node';
import { createAppCore } from './lib/app-core.mjs';
import { isPublicAssetPath, isPublicPagePath, normalizeRoutePath, patchInitialHtml, PUBLIC_PAGE_FILES } from './lib/route-guard.mjs';
import { inspectUrlWaf, isAllowedHttpMethod, isBadBotUserAgent } from './lib/security.mjs';

const WORKER_PORT = 8787;
const EDGE_AUTH_RATE_LIMIT_PATHS = new Set(['/api/login', '/api/auth/reauthenticate', '/api/change-password']);

async function enforceDistributedEdgeRateLimit(request, env, url, normalizedPath) {
  if (!normalizedPath.startsWith('/api/') || normalizedPath === '/api/health') return null;
  const isAuthRoute = EDGE_AUTH_RATE_LIMIT_PATHS.has(normalizedPath);
  const limiter = isAuthRoute ? env.EDGE_LOGIN_RL : env.EDGE_API_RL;
  if (!limiter || typeof limiter.limit !== 'function') return null;
  const rawIp = String(request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || 'unknown').split(',')[0].trim().slice(0, 64);
  const key = `${isAuthRoute ? 'auth' : 'api'}:${rawIp}`;
  try {
    const result = await limiter.limit({ key });
    if (result && result.success === false) {
      return jsonResponse({
        error: isAuthRoute
          ? 'Demasiados intentos de autenticación desde tu conexión. Espera un minuto.'
          : 'Límite distribuido de solicitudes excedido. Intenta de nuevo en un minuto.',
      }, 429, { 'Retry-After': '60' });
    }
  } catch (err) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), level: 'warn', event: 'edge_ratelimit_error', message: err instanceof Error ? err.message : String(err) }));
  }
  return null;
}

let cachedApp = null;
let cachedConfig = null;

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Permitted-Cross-Domain-Policies': 'none',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
      ...extraHeaders,
    },
  });
}

async function getOrCreateApp(env) {
  const supabaseUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const supabaseSecretKey = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const adminUser = String(env.RED_GLOBAL_ADMIN_USER || 'admin').trim();
  const adminPassword = String(env.RED_GLOBAL_ADMIN_PASSWORD || '');
  const encryptionKey = String(env.APP_ENCRYPTION_KEY || supabaseSecretKey || '');
  const enforceHttps = env.ENFORCE_HTTPS !== '0';
  const trustProxy = String(env.TRUST_PROXY || 'cloudflare');
  const turnstileSecretKey = String(env.TURNSTILE_SECRET_KEY || '');
  const allowPrivateApiUrls = env.ALLOW_PRIVATE_API_URLS === '1';
  const requireAdminMfa = env.REQUIRE_ADMIN_MFA === '1';
  const allowedOrigins = String(env.ALLOWED_ORIGINS || '');

  const sameConfig = cachedApp && cachedConfig
    && cachedConfig.supabaseUrl === supabaseUrl
    && cachedConfig.supabaseSecretKey === supabaseSecretKey
    && cachedConfig.adminUser === adminUser
    && cachedConfig.adminPassword === adminPassword
    && cachedConfig.encryptionKey === encryptionKey
    && cachedConfig.enforceHttps === enforceHttps
    && cachedConfig.trustProxy === trustProxy
    && cachedConfig.turnstileSecretKey === turnstileSecretKey
    && cachedConfig.allowPrivateApiUrls === allowPrivateApiUrls
    && cachedConfig.requireAdminMfa === requireAdminMfa
    && cachedConfig.allowedOrigins === allowedOrigins;

  if (sameConfig) return cachedApp;

  if (cachedApp) {
    await cachedApp.close();
    cachedApp = null;
    cachedConfig = null;
  }

  const app = createAppCore({
    env,
    supabaseUrl,
    supabaseSecretKey,
    adminUser,
    adminPassword,
    encryptionKey,
    enforceHttps,
    trustProxy,
    turnstileSecretKey,
    allowPrivateApiUrls,
    requireAdminMfa,
    lazyBootstrap: true,
    enableSseHeartbeat: false,
    enablePruneTimer: false,
    statelessSse: true,
    quiet: true,
  });

  app.server.listen(WORKER_PORT);
  cachedApp = app;
  cachedConfig = {
    supabaseUrl,
    supabaseSecretKey,
    adminUser,
    adminPassword,
    encryptionKey,
    enforceHttps,
    trustProxy,
    turnstileSecretKey,
    allowPrivateApiUrls,
    requireAdminMfa,
    allowedOrigins,
  };
  return app;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!isAllowedHttpMethod(request.method)) {
      return jsonResponse({ error: 'Método HTTP no permitido.' }, 405);
    }
    if (url.pathname !== '/api/health') {
      if (isBadBotUserAgent(request.headers.get('user-agent') || '')) {
        return jsonResponse({ error: 'Acceso bloqueado por protección antibots.' }, 403);
      }
      const waf = inspectUrlWaf(request.url, url.pathname, url.search);
      if (waf.blocked) {
        return jsonResponse({ error: waf.message }, waf.status);
      }
    }
    const normalizedPath = normalizeRoutePath(url.pathname);
    const edgeRateLimitRes = await enforceDistributedEdgeRateLimit(request, env, url, normalizedPath);
    if (edgeRateLimitRes) return edgeRateLimitRes;
    const isReadMethod = request.method === 'GET' || request.method === 'HEAD';

    if (isReadMethod && (normalizedPath === '/' || normalizedPath === '/index.html' || normalizedPath === '/acceso')) {
      if (env.ASSETS?.fetch) {
        const indexRequest = new Request(new URL('/index.html', url.origin), {
          method: request.method,
          headers: request.headers,
        });
        const assetRes = await env.ASSETS.fetch(indexRequest);
        const finalHeaders = new Headers(assetRes.headers);
        finalHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        finalHeaders.set('Pragma', 'no-cache');
        finalHeaders.append('Vary', 'Cookie');
        if (request.method === 'HEAD' || !assetRes.ok) {
          return new Response(request.method === 'HEAD' ? null : assetRes.body, {
            status: assetRes.status,
            headers: finalHeaders,
          });
        }
        const html = patchInitialHtml(await assetRes.text(), {
          pathname: url.pathname,
          searchParams: url.searchParams,
          cookieHeader: request.headers.get('cookie') || '',
        });
        finalHeaders.delete('content-length');
        finalHeaders.delete('etag');
        return new Response(html, { status: assetRes.status, headers: finalHeaders });
      }
      return jsonResponse({ error: 'Activos estáticos no disponibles.' }, 503);
    }

    if (isReadMethod && !url.pathname.startsWith('/api/') && PUBLIC_PAGE_FILES[normalizedPath]) {
      if (env.ASSETS?.fetch) {
        const pageRequest = new Request(new URL(PUBLIC_PAGE_FILES[normalizedPath], url.origin), {
          method: request.method,
          headers: request.headers,
        });
        return env.ASSETS.fetch(pageRequest);
      }
      return jsonResponse({ error: 'Activos estáticos no disponibles.' }, 503);
    }

    if (isReadMethod && !url.pathname.startsWith('/api/') && (isPublicAssetPath(normalizedPath) || isPublicPagePath(normalizedPath))) {
      if (env.ASSETS?.fetch) return env.ASSETS.fetch(request);
      return jsonResponse({ error: 'Ruta no encontrada.' }, 404);
    }

    const supabaseUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
    const supabaseSecretKey = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!supabaseUrl || !supabaseSecretKey) {
      if (!url.pathname.startsWith('/api/')) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: '/?acceso=1',
            'Cache-Control': 'no-store, no-cache, must-revalidate, private',
            Pragma: 'no-cache',
          },
        });
      }
      console.error(JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        event: 'missing_supabase_env',
        path: url.pathname,
        hasUrl: Boolean(supabaseUrl),
        hasSecretKey: Boolean(supabaseSecretKey),
      }));
      return jsonResponse({
        error: 'Faltan variables de entorno del servidor. Configura SUPABASE_URL y SUPABASE_SECRET_KEY en Cloudflare Workers y vuelve a desplegar.',
      }, 503);
    }

    try {
      await getOrCreateApp(env);
      const headers = new Headers(request.headers);
      if (url.protocol === 'https:' && !headers.has('x-forwarded-proto')) {
        headers.set('x-forwarded-proto', 'https');
      }
      const forwardedRequest = new Request(request, { headers });
      const nodeRes = await handleAsNodeRequest(WORKER_PORT, forwardedRequest);
      const assetPath = nodeRes.headers.get('x-red-asset');
      if (assetPath && env.ASSETS?.fetch) {
        const assetRes = await env.ASSETS.fetch(new Request(new URL(assetPath, url.origin), { method: 'GET' }));
        const finalHeaders = new Headers(nodeRes.headers);
        finalHeaders.delete('x-red-asset');
        finalHeaders.set('Content-Type', assetRes.headers.get('content-type') || 'text/html; charset=utf-8');
        finalHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        finalHeaders.set('Pragma', 'no-cache');
        const segments = normalizedPath.split('/').filter(Boolean);
        if (assetPath === '/index.html' && segments.length >= 2) {
          const html = await assetRes.text();
          const patched = /<base\s/i.test(html)
            ? html
            : html.replace(/<head([^>]*)>/i, '<head$1>\n    <base href="/" />');
          finalHeaders.delete('content-length');
          return new Response(patched, { status: nodeRes.status, headers: finalHeaders });
        }
        return new Response(assetRes.body, { status: nodeRes.status, headers: finalHeaders });
      }
      return nodeRes;
    } catch (error) {
      console.error(JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        event: 'worker_api_error',
        path: url.pathname,
        method: request.method,
        message: error instanceof Error ? error.message : String(error),
      }));
      return jsonResponse({ error: 'Ocurrió un error interno en el servidor.' }, 500);
    }
  },
};
