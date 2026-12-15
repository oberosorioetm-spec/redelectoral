# PRD — Red electoral regional

**Estado:** aprobado por el usuario  
**Alcance:** una campaña en Colombia, para un departamento o municipio. Uso en computador, tableta y móvil.

## Para quién es y qué busca

La app organiza el trabajo de una sola campaña. Solo se registran personas que aceptan apoyar; no es un padrón general de electores. Antes de guardar un simpatizante, quien lo registra confirma esa aceptación. Se guarda quién la confirmó y cuándo.

La app permite organizar cuentas y territorios, registrar simpatizantes, consultar el puesto y la mesa mediante una API (servicio al que la app solicita datos), controlar metas y, en etapas posteriores, coordinar testigos y el barrido electoral (marcar qué simpatizantes ya votaron). El número de votantes por mesa será el conteo automático de simpatizantes elegibles marcados como votantes.

## Usuarios y permisos

- **Admin global:** crea, bloquea y restablece la contraseña de la única cuenta de candidato. Configura y prueba la conexión de la API y ve los datos que devuelve. Puede ver el conteo de consultas por campaña y, por persona del equipo, solo el usuario y cuántas consultas hizo. No ve simpatizantes ni reportes de campaña.
- **Candidato:** administra cuentas del equipo, cambia territorios, establece o cambia la fecha única de elección, consulta y corrige simpatizantes, revisa la auditoría (registro de quién cambió qué y cuándo), ve el resumen ejecutivo y descarga reportes.
- **Jefe de campaña:** administra cuentas de coordinadores, líderes y testigos; asigna municipios a coordinadores, puestos y mesas a municipios, metas a coordinadores y líderes, y testigos a mesas dentro de los municipios asignados. Puede consultar y corregir simpatizantes, reasignarlos entre líderes, restablecer contraseñas del equipo, revisar auditoría y descargar reportes completos. Configura la fecha de elección; el candidato puede cambiarla.
- **Coordinador:** gestiona simpatizantes registrados por líderes bajo su supervisión, incluso si viven en otro municipio: consulta, corrige, verifica o marca inválido, retira y reactiva. Descarga reportes de su zona y consulta datos de testigos de su municipio. Asigna barrios y veredas de su zona a líderes. El candidato puede cambiar territorios de coordinadores y líderes; el territorio de cada líder debe pertenecer al municipio de su coordinador.
- **Líder:** registra simpatizantes desde cualquier lugar de la región, y consulta y corrige los que tiene asignados. Puede verificar, marcar inválido o retirar sus registros, y marcar/deshacer el barrido. Puede gestionar simpatizantes fuera de su territorio asignado; cada registro se asocia al líder que lo captó y al territorio que indique la API o que se complete manualmente.
- **Testigo:** inicia sesión y solo puede consultar la lista de simpatizantes reportados a su mesa y marcar/deshacer si ya votaron. No administra datos, asistencia, cuentas ni totales manuales.

Cada campaña tiene una cuenta de candidato y una de jefe de campaña. Los nombres de usuario son únicos; las cuentas creadas reciben contraseña temporal que debe cambiarse al primer ingreso. El jefe puede restablecer contraseñas del equipo; el admin global, la del candidato. Una cuenta bloqueada no puede entrar. Sus registros se conservan y quedan disponibles para reasignación por el jefe.

## Simpatizantes, API y reglas de datos

El registro guarda documento (obligatorio y completo), nombre (obligatorio), teléfono (opcional), municipio, barrio/vereda, puesto y mesa (opcionales si no se obtienen). El documento identifica duplicados. Si ya existe, se avisa y no se crea otro registro.

Al registrar, la app consulta la API por documento. La API devuelve puesto y mesa; quien registra confirma el resultado antes de guardarlo y puede corregirlo después. Si no hay resultado o falla la consulta, el registro se guarda pendiente y quien lo registró puede completar manualmente municipio, barrio/vereda, puesto y mesa. Los roles autorizados pueden volver a consultar la API. Una respuesta con más de un resultado se trata como sin resultado. Si falta la mesa aunque venga el puesto, queda pendiente para completar. La lista de puestos y mesas debe existir en la app; si no hay un resultado válido, no se inventa uno.

Quien registró, su coordinador, el candidato y el jefe de campaña pueden ver y corregir los datos personales. El nuevo líder que recibe un registro reasignado puede gestionarlo como propio; el historial conserva a quien lo registró originalmente. Si el líder queda bloqueado y aún no se reasigna, solo candidato y jefe pueden gestionarlo. El coordinador que supervisaba al líder puede reactivar un registro retirado.

Estados de gestión: **pendiente** (faltan datos opcionales), **verificado**, **inválido** (la persona ya no apoya) y **retirado**. Los inválidos y retirados no cuentan para metas ni aparecen en el barrido; siguen en la lista de gestión. Solo el coordinador puede reactivar un retirado; al reactivarlo vuelve a contar y aparece en el barrido. Líder asignado y coordinador pueden volver a verificar un inválido. Antes de retirar, se conserva el registro para historial.

## Elección, testigos y trabajo sin conexión

La fecha de elección es única para la campaña. Candidato y jefe configuran el trabajo de testigos y barrido antes de la elección y durante el día electoral; después, esos datos quedan solo para consulta. El jefe crea testigos y asigna cada uno a una sola mesa; una mesa admite como máximo un testigo asignado a la vez. Si no asiste, queda como “no asistió” y la mesa puede asignarse a otra persona. Asistencia: pendiente, asistió o no asistió; coordinador y jefe pueden corregirla. Coordinador y jefe confirman asistencia. El jefe y coordinadores pueden descargar reportes según su alcance; el candidato puede descargar los de campaña. Los reportes incluyen simpatizantes por territorio y líder, estados, mesas, testigos y asistencia.

La app debe permitir trabajar sin conexión con datos que ya estaban cargados en el dispositivo, incluyendo altas y cambios de simpatizantes, barrido, asistencia y asignaciones/totales aplicables. Las consultas API requieren conexión; el registro queda pendiente y se completa manualmente hasta reconectar. El documento se reserva localmente para evitar duplicados en ese dispositivo y se valida al sincronizar. Si aparece un duplicado, quien ingresó los datos compara y puede copiar información faltante al registro existente. Ante cambios simultáneos, prevalece el último cambio recibido; se registra quién y cuándo, y se muestra un aviso de conflicto.

## MVP: primera versión útil

El MVP incluye: acceso por roles y creación/restablecimiento de cuentas; campaña y territorios; registro, consulta, corrección, verificación, retiro y reactivación de simpatizantes; detección de duplicados; consulta de puesto/mesa por API con configuración del admin global y captura manual cuando no haya resultado; metas básicas por coordinador y líder. Testigos, asistencia, barrido, reportes ejecutivos, modo sin conexión y auditoría completa quedan para etapas posteriores del backlog.

## Por ahora no

- Reuniones.
- Mensajes directos y boletines.
- Registro de personas que no hayan aceptado apoyar.
- Ingreso manual del total de votantes por mesa; el total será automático a partir del barrido.

## Cómo sé que está lista

- Puedo crear una cuenta de candidato desde admin global y el candidato puede crear o administrar el equipo con los permisos descritos.
- Puedo registrar un simpatizante solo con nombre, documento y aceptación; un documento repetido muestra un aviso y no crea otro registro.
- Al consultar la API, puedo confirmar el puesto y la mesa; si falla o no encuentra resultado, puedo guardar pendiente y completar los datos manualmente.
- Veo metas de simpatizantes por líder y coordinador; un inválido o retirado deja de contarse, y un retirado reactivado vuelve a contarse.
- Una persona solo ve y cambia la información permitida para su rol y relación territorial.

## Decisiones por confirmar durante el diseño

- Aún no se ha identificado el proveedor/API concreta; el admin global podrá configurar su conexión. La disponibilidad y los datos que realmente permita consultar deberán confirmarse antes de integrar.
- El MVP no incluye modo sin conexión, testigos, barrido ni reportes; están descritos como alcance posterior, aunque sí son parte de la visión completa acordada.
