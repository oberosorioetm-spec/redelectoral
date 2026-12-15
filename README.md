# Red Electoral

Primer corte funcional: configurar una campaña única, crear la cuenta del candidato desde admin global y crear la cuenta del jefe de campaña desde el perfil del candidato.

## Requisitos

- Node.js 22.13 o posterior (incluye la base de datos SQLite usada por esta versión).

## Iniciar en Windows PowerShell

Desde la carpeta del proyecto:

```powershell
node server.mjs
```

Abre [http://localhost:4174](http://localhost:4174). En el primer inicio, la consola muestra una sola vez la contraseña generada para la cuenta inicial `admin`. Guárdala en un lugar seguro. Si defines `RED_GLOBAL_ADMIN_USER` y `RED_GLOBAL_ADMIN_PASSWORD` antes del primer inicio, esos datos crearán la cuenta inicial.

La información se guarda en `.data/campaign.sqlite`. Para elegir otra ubicación antes de iniciar, define `RED_ELECTORAL_DB`. La app no almacena contraseñas temporales en el navegador; estas se guardan en el servidor como claves protegidas y se deben cambiar al primer acceso.

Este corte es una instalación local de una sola campaña. Aún no incluye usuarios de coordinador/líder/testigo, conexión con una API electoral real ni funcionamiento sin conexión.

El servidor local escucha solo en este computador. Para entrar desde tabletas o móviles será necesario publicar la app en un servidor compartido más adelante.
