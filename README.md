# GOVENTIA (GOVENTIA COLOMBIA)

Plataforma tecnológica de gestión territorial para Colombia: administración de estructuras, cuentas y roles, metas, registros, puestos y mesas, auditoría y reportes Excel/CSV.

## Requisitos

- Node.js `>= 22.13.0`.

## Inicio local

```powershell
npm start
```

Abre `http://localhost:4174`.

- **Modo local (SQLite):** sin variables de Supabase, los datos se guardan en `.data/campaign.sqlite` (configurable con `RED_ELECTORAL_DB`). En el primer arranque, la consola imprime una sola vez la contraseña inicial de la cuenta `admin` (o puedes definir `RED_GLOBAL_ADMIN_USER` y `RED_GLOBAL_ADMIN_PASSWORD`).
- **Modo Supabase Postgres:** define las variables documentadas en `.env.example` (`SUPABASE_URL` y claves de servicio). Nunca coloques claves en `public/`.

## Pruebas

```powershell
npm test
```

## Estructura principal

- `server.mjs`: punto de entrada HTTP.
- `lib/`: rutas API, almacenamiento (SQLite / Supabase), seguridad (HTTPS/HSTS, WAF, rate limit) y exportación `.xlsx`.
- `public/`: interfaz estática (portada, acceso, paneles por rol, páginas legales y `404.html`).
- `supabase/migrations/`: esquema y políticas RLS por campaña y rol.
