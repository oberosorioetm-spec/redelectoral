# Auto-alojamiento de Red Electoral (Docker + Caddy)

Esta guía te permite desplegar **Red Electoral** en tu propio servidor (VPS) con tu dominio personalizado y **HTTPS automático (Let's Encrypt)** mediante **Docker Compose** y **Caddy**.

El contenedor `app` (Node.js) **no expone el puerto `3000` al exterior**: todo el tráfico público entra únicamente por Caddy (`80`/`443`), con compresión (`zstd`/`gzip`), bloqueo en borde de rutas de escaneo y *streaming* inmediato para actualizaciones en vivo (SSE `/api/events`).

## Requisitos previos

- Un servidor Linux (VPS) con Docker y Docker Compose v2 instalados.
- Un dominio propio con acceso a sus registros DNS.
- Puertos `80/tcp`, `443/tcp` y `443/udp` abiertos en el firewall del servidor.

## 1. Configura tu DNS

En el panel de tu proveedor de dominio, crea un registro `A` (y opcionalmente `AAAA` si usas IPv6):

- **Tipo:** `A`
- **Nombre / Host:** `@` (o un subdominio como `redelectoral`)
- **Valor:** la dirección IPv4 pública de tu VPS

Espera a que el DNS propague antes de levantar Caddy para que Let's Encrypt valide el dominio al primer intento.

## 2. Clona el repositorio y configura `.env`

```bash
git clone https://github.com/oberosorioetm-spec/redelectoral.git
cd redelectoral
cp .env.example .env
```

Genera una clave de cifrado para tokens en reposo (`APP_ENCRYPTION_KEY`):

```bash
openssl rand -hex 32
```

Edita `.env` con tus valores reales (nunca subas `.env` a Git):

```env
APP_DOMAIN=redelectoral.tudominio.com
SUPABASE_URL=https://tu-proyecto.supabase.co
SUPABASE_SECRET_KEY=tu_clave_secreta_de_supabase
APP_ENCRYPTION_KEY=pega_aqui_el_resultado_de_openssl_rand_hex_32
FORCE_HTTPS=1
TRUST_PROXY=1
```

> **Nota opcional (correo de avisos SSL):** si quieres recibir notificaciones de vencimiento de Let's Encrypt, descomenta el bloque `# { email admin@tudominio.com }` al inicio de `Caddyfile` y coloca tu correo real.

## 3. Levanta la plataforma

```bash
docker compose up -d --build
```

Caddy solicitará y renovará automáticamente el certificado TLS, y redirigirá `http://` → `https://`.

## 4. Verifica el funcionamiento

```bash
docker compose ps
curl -I https://redelectoral.tudominio.com/api/health
docker compose logs -f caddy app
```

Deberías recibir respuesta `200 OK` desde `/api/health` y ver los contenedores `app` (healthy) y `caddy` en ejecución.

## 5. Actualizaciones y nota sobre Cloudflare

Para actualizar a la última versión del repositorio:

```bash
git pull && docker compose up -d --build
```

**Si usas el proxy de Cloudflare (nube naranja):**
- Configura el modo SSL/TLS en Cloudflare como **Full (strict)**.
- Cambia en `.env` la variable `TRUST_PROXY=cloudflare` para que el backend valide correctamente la IP real de los visitantes detrás de Cloudflare.
