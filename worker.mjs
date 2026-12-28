import { handleAsNodeRequest } from 'cloudflare:node';
import { createAppCore } from './lib/app-core.mjs';

const WORKER_PORT = 8787;

let cachedApp = null;
let cachedConfig = null;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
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

  const sameConfig = cachedApp && cachedConfig
    && cachedConfig.supabaseUrl === supabaseUrl
    && cachedConfig.supabaseSecretKey === supabaseSecretKey
    && cachedConfig.adminUser === adminUser
    && cachedConfig.adminPassword === adminPassword
    && cachedConfig.encryptionKey === encryptionKey
    && cachedConfig.enforceHttps === enforceHttps
    && cachedConfig.trustProxy === trustProxy
    && cachedConfig.turnstileSecretKey === turnstileSecretKey
    && cachedConfig.allowPrivateApiUrls === allowPrivateApiUrls;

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
  };
  return app;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const normalizedPath = url.pathname.replace(/\/+$/, '') || '/';

    if (normalizedPath === '/acceso' && (request.method === 'GET' || request.method === 'HEAD')) {
      if (env.ASSETS?.fetch) {
        const indexRequest = new Request(new URL('/index.html', url.origin), {
          method: request.method,
          headers: request.headers,
        });
        return env.ASSETS.fetch(indexRequest);
      }
      return jsonResponse({ error: 'Activos estáticos no disponibles.' }, 503);
    }

    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS?.fetch) return env.ASSETS.fetch(request);
      return jsonResponse({ error: 'Ruta no encontrada.' }, 404);
    }

    const supabaseUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
    const supabaseSecretKey = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!supabaseUrl || !supabaseSecretKey) {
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
      return await handleAsNodeRequest(WORKER_PORT, forwardedRequest);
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
