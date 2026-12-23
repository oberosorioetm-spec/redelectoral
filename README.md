# Red Electoral

Plataforma web para organizar campañas electorales por departamento, municipio, barrio y vereda: gestión de cuentas y roles, metas, registro de simpatizantes con consulta de documento, puestos y mesas, testigos, barrido electoral, auditoría y reportes Excel.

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
