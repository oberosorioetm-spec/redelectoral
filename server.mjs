import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './lib/app.mjs';

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (key && !(key in process.env)) process.env[key] = val;
  }
}

loadEnvFile(join(import.meta.dirname, '.env'));

const app = createApp();
const port = Number(process.env.PORT || 4174);
const host = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const backlog = Math.max(511, Number(process.env.TCP_BACKLOG || 4096));

app.server.listen({ port, host, backlog }, () => {
  const modeLabel = app.backend === 'supabase' ? 'Supabase Postgres' : 'SQLite local (.data/campaign.sqlite)';
  console.log(`Red Electoral disponible en http://${host === '0.0.0.0' ? 'localhost' : host}:${port} · Base de datos: ${modeLabel}`);
  if (app.backend === 'sqlite' && (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL) && !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)) {
    console.log('Aviso: SUPABASE_URL está definida, pero falta SUPABASE_SECRET_KEY en .env para activar Supabase en el servidor.');
  }
  console.log('Para cerrar el servidor, presiona Ctrl+C.');
});

const shutdown = () => {
  app.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
