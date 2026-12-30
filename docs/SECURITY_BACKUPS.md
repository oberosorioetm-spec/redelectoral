# Guía de Seguridad, Copias de Seguridad y Recuperación — GOVENTIA

Este documento describe los procedimientos operativos para respaldar, recuperar, rotar secretos y responder a incidentes en **GOVENTIA** (**GOVENTIA COLOMBIA**, Cloudflare Workers + Supabase Postgres / SQLite local).

---

## 1. Copias de seguridad y recuperación en Supabase Postgres (Producción)

### Respaldos automáticos y Point-in-Time Recovery (PITR)
- Verifica en **Supabase Dashboard → Database → Backups** que los respaldos diarios automáticos estén activos.
- En planes que lo incluyan, habilita **Point-in-Time Recovery (PITR)** para restauraciones con precisión de minutos.

### Respaldo lógico manual (`pg_dump`)
Ejecuta desde un entorno seguro con acceso al string de conexión **directo** (no publiques ni subas el archivo `.dump` a Git):

```bash
export DATABASE_URL="postgresql://postgres:<PASSWORD>@db.<PROJECT_REF>.supabase.co:5432/postgres?sslmode=require"
pg_dump "$DATABASE_URL" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --schema=public \
  --file="goventia-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

### Restauración y verificación en entorno de pruebas
1. Restaura **primero** en un proyecto/base de pruebas (nunca directamente sobre producción sin verificar):
   ```bash
   pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$STAGING_DATABASE_URL" goventia-YYYYMMDDTHHMMSSZ.dump
   ```
2. Ejecuta todas las migraciones idempotentes pendientes, especialmente `014_rls_user_isolation.sql`, `015_zero_trust_mfa_sessions.sql`, `016_rls_defense_in_depth.sql` y `019_security_audit_hardening.sql`.
3. Comprueba el conteo de filas por tabla (`campaigns`, `users`, `supporters`, `audit_logs`, `polling_stations`, `witness_assignments`).
4. Verifica que RLS esté activo en las 13 tablas públicas:
   ```sql
   SELECT tablename, rowsecurity
   FROM pg_tables
   WHERE schemaname = 'public'
   ORDER BY tablename;
   ```

---

## 2. Copias de seguridad y recuperación en SQLite local

Cuando ejecutas en modo local (`.data/campaign.sqlite` con modo WAL), **no copies el archivo mientras esté escribiendo sin usar `.backup`**, para evitar corrupción:

```bash
sqlite3 .data/campaign.sqlite ".backup '.data/backup-$(date -u +%Y%m%dT%H%M%SZ).sqlite'"
```

Para restaurar:
1. Detén el proceso Node (`server.mjs`).
2. Conserva una copia de seguridad del archivo actual.
3. Reemplaza `.data/campaign.sqlite` con el respaldo verificado (elimina `.sqlite-wal` y `.sqlite-shm` antiguos).
4. Inicia el servidor y verifica `GET /api/health`.

---

## 3. Gestión y rotación de secretos

Secretos configurados actualmente en Cloudflare Workers (`app`):
- `SUPABASE_URL` — URL del proyecto Supabase (solo servidor).
- `SUPABASE_SECRET_KEY` — clave secreta (`service_role` / `sb_secret_`), **nunca** en `public/`.
- `APP_ENCRYPTION_KEY` — clave dedicada AES-256-GCM para cifrar tokens de API electoral en reposo.

### Procedimiento de rotación de `APP_ENCRYPTION_KEY`
1. Genera una nueva clave de 32 bytes aleatorios (`base64url`).
2. Actualiza `APP_ENCRYPTION_KEY` en Cloudflare Workers (`npx wrangler secret put APP_ENCRYPTION_KEY`).
3. Mientras no se vuelva a guardar el token en **Configuración API**, el servidor intentará descifrar automáticamente tokens antiguos con `SUPABASE_SECRET_KEY` como respaldo (`decryptSecret(..., key, legacyKey)`).
4. Vuelve a guardar el token desde el panel de Admin Global para recifrarlo con la nueva clave dedicada.

### Si se filtra `SUPABASE_SECRET_KEY`
1. Rótala de inmediato en **Supabase → Settings → API**.
2. Actualízala en Cloudflare Workers (`npx wrangler secret put SUPABASE_SECRET_KEY`) y en tu `.env` local.
3. Verifica `GET /api/health` (`200 OK`, `{"ok":true,"backend":"supabase"}`).

---

## 4. Monitoreo de seguridad y respuesta a incidentes

- **Telemetría en vivo (solo Admin Global)**: `GET /api/admin/security-events` devuelve contadores por tipo (`unauthorized_access`, `forbidden_role`, `csrf_failed`, `cross_tenant_attempt`, `waf_url_blocked`, `waf_payload_blocked`, `bot_blocked`, `cors_blocked`, `temp_ip_blocked`, `user_rate_limit_exceeded`, `internal_error`), últimos eventos saneados (sin contraseñas, tokens ni cookies) e IPs bloqueadas temporalmente.
- **Cerrar todas las sesiones propias**: `POST /api/logout-all` (invalida todas las sesiones del usuario en todos los dispositivos y cierra sus streams SSE).
- **Revocar sesiones de una cuenta comprometida (solo Admin Global)**: `POST /api/admin/users/:id/revoke-sessions` (invalida sesiones activas, cierra streams SSE y registra el evento en auditoría).
- **Suspender cuenta comprometida**: `POST /api/admin/users/:id/block` o `POST /api/team/:id/block` (también revoca sus sesiones inmediatamente).

---

## 5. Lista de verificación periódica (DevSecOps)
- [ ] Revisar `GET /api/admin/security-events` y **Cloudflare Workers Observability / Logs**.
- [ ] Confirmar que `public/` no contenga secretos ni referencias a variables de entorno (`node --test tests/secrets-hygiene.test.mjs`).
- [ ] Confirmar que las 13 tablas de Supabase tengan `rowsecurity = true` y que `anon`/`authenticated` no tengan acceso a `sessions` ni `api_config`.
- [ ] Probar restauración de un respaldo al menos una vez antes de cada jornada electoral.
- [ ] Mantener `ALLOWED_ORIGINS` vacío (solo mismo origen) salvo que exista un dominio frontend externo expresamente autorizado.
