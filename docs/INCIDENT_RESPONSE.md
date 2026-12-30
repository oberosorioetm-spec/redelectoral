# Plan de Respuesta a Incidentes y Matriz Zero Trust (OWASP ASVS)

Este documento define el protocolo operativo de detección, contención, erradicación, recuperación y verificación **Zero Trust** para **GOVENTIA** (**GOVENTIA COLOMBIA**).

---

## 1. Plan de Respuesta ante Incidentes

### Fase 1 — Detección y Triage
- Revisar `GET /api/admin/audit` (auditoría persistente inmutable en BD, solo `global_admin`) y `GET /api/admin/security-events` (telemetría en vivo, solo `global_admin`):
  - `session_hijack_suspected`: reutilización de cookie desde otro `User-Agent` (sesión ya revocada automáticamente).
  - `suspicious_login_anomaly`: acceso exitoso desde red (`/24` o `/48`) o dispositivo distinto al último ingreso.
  - `mfa_failed` / `mfa_recovery_used`: fallos o consumo de códigos de recuperación TOTP.
  - `cross_tenant_attempt` / `url_tampering_attempt` / `forbidden_route`: intentos de acceso cruzado o escalamiento.
  - `temp_ip_blocked` / `waf_url_blocked` / `waf_payload_blocked` / `bot_blocked` / `cors_blocked`: ataques automatizados.
  - `sensitive_export` / `sensitive_audit_read`: acceso y descarga de datos personales o auditoría.
- Correlacionar con **Cloudflare Workers Observability → Logs / Traces** y **Supabase → Logs**.

### Fase 2 — Contención Inmediata
1. **Cuenta comprometida**:
   - `POST /api/admin/users/:id/revoke-sessions` → invalida todas las sesiones activas y cierra sus streams SSE.
   - `POST /api/admin/users/:id/block` → suspende el acceso y registra autor/rol.
   - Si es el propio usuario: `POST /api/logout-all`.
2. **Campaña comprometida**:
   - `POST /api/admin/campaigns/:id/suspend` → bloquea el acceso de todos los usuarios de esa campaña y revoca sus sesiones.
3. **Clave o secreto comprometido**:
   - Rotar `SUPABASE_SECRET_KEY` en Supabase Dashboard y `npx wrangler secret put SUPABASE_SECRET_KEY`.
   - Rotar `APP_ENCRYPTION_KEY` (`npx wrangler secret put APP_ENCRYPTION_KEY`) y volver a guardar el token de API electoral en el panel Admin Global.

### Fase 3 — Erradicación, Evidencia y Recuperación
- Conservar registros JSON de `security-events` y tabla `audit_logs` (sin contraseñas ni tokens).
- Restablecer contraseñas temporales de cuentas afectadas (`must_change_password = true`).
- Restaurar desde respaldo verificado siguiendo [docs/SECURITY_BACKUPS.md](./SECURITY_BACKUPS.md) si hubo alteración de datos.
- Activar `REQUIRE_ADMIN_MFA=1` una vez que `global_admin` complete el enrolamiento MFA (`/api/mfa/setup` → `/api/mfa/enable`).

---

## 2. Matriz de Verificación Zero Trust / OWASP ASVS (Nivel 3 cuando aplica)

| Control | Estado | Implementación / Pendiente |
| :--- | :--- | :--- |
| Denegación por defecto de rutas y APIs | Verificado localmente | `lib/route-guard.mjs`, `worker.mjs`, `wrangler.jsonc` (`run_worker_first: true`), `public/403.html` |
| Validación independiente por endpoint | Verificado localmente | `requireSession()` + `isSameCampaign()` + `canManageSupporter()` + gate automático en `scripts/security-check.mjs` |
| Contraseñas seguras (`scrypt` + `timingSafeEqual`) | Verificado localmente | `lib/app-core.mjs` |
| MFA TOTP (RFC 6238) + códigos de recuperación + anti-replay | Verificado localmente | `lib/mfa.mjs`, `/api/mfa/setup`, `/api/mfa/enable`, `/api/mfa/disable`, `REQUIRE_ADMIN_MFA=1` |
| Expiración por inactividad y detección de secuestro de sesión (UA binding) | Verificado localmente | `getSession()` en `lib/app-core.mjs`, `SESSION_IDLE_MINUTES=30` |
| Reautenticación obligatoria y rotación de sesión en operaciones críticas | Verificado localmente | `/api/auth/reauthenticate`, `REAUTH_WINDOW_MINUTES=15` (`DELETE` campaña/equipo, `PUT api-config`, `POST mfa/disable`) |
| Auditoría de exportaciones sensibles y lecturas de auditoría | Verificado localmente | `GET /api/reports/export`, `GET /api/audit`, `GET /api/admin/audit` (persistente e inmutable vía triggers) |
| Protección CORS, CSP, HSTS, WAF app y borde Worker, rate limit IP + usuario, bloqueo temporal proporcional | Verificado localmente | `lib/security.mjs`, `worker.mjs`, `public/_headers` (`X-Permitted-Cross-Domain-Policies: none`) |
| RLS e inmutabilidad de logs en Supabase | Migraciones listas | `014_rls_user_isolation.sql`, `015_zero_trust_mfa_sessions.sql`, `016_rls_defense_in_depth.sql`, `019_security_audit_hardening.sql` *(verificar/aplicar migraciones pendientes en Supabase SQL Editor)* |
| Gate de seguridad CI/CD y SAST | Creado localmente | `scripts/security-check.mjs`, `.github/workflows/security-gate.yml` |
| **Passkeys / WebAuthn** | Pendiente | Requiere UI de registro/login + librería o implementación CBOR/COSE WebAuthn dedicada |
| **Cloudflare Zone WAF / DDoS avanzado / Rate Limiting distribuido** | Pendiente (manual/plan) | Configurar en dashboard de Cloudflare (ideal con dominio propio en zona Cloudflare) |
| **Cloudflare Turnstile (widget frontend)** | Pendiente (manual) | Backend listo para `TURNSTILE_SECRET_KEY`; falta crear widget, incrustar en login y ajustar CSP |
| **Alertas externas (correo/Slack/webhook) y SIEM** | Pendiente (manual) | Integrar Logpush o webhook externo cuando se defina canal de alertas |
