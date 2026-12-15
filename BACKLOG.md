# Backlog — Red electoral regional

Tareas pequeñas y ordenadas por prioridad. **[MVP]** marca las tareas necesarias para la primera versión útil; las tareas posteriores empiezan debajo del límite. Una tarea se mueve a **En curso** cuando se inicia y a **Terminado** cuando se puede probar según su resultado indicado.

## Por hacer

9. **[MVP] Cambiar el municipio de un coordinador** — Permitir guardar el cambio aunque algunos líderes queden sin territorio válido, y permitirles seguir trabajando. **Se prueba:** esos líderes pueden entrar y registrar simpatizantes mientras se actualiza su territorio.
10. **[MVP] Configurar puestos y mesas** — El jefe crea y asigna puestos y mesas existentes a municipios. **Se prueba:** solo se puede elegir una mesa registrada dentro de un puesto configurado.
11. **[MVP] Aplicar permisos por rol y relación** — Restringir vistas y cambios según el PRD, incluidos datos personales y simpatizantes del líder asignado a cada coordinador. **Se prueba:** una cuenta no puede ver ni modificar datos fuera de sus permisos.
12. **[MVP] Registrar aceptación de apoyo** — Antes de guardar, quien captura confirma la aceptación; guardar quién y cuándo la confirmó. **Se prueba:** sin marcar aceptación no se guarda el simpatizante y la confirmación queda visible en su historial.
13. **[MVP] Crear un simpatizante** — Guardar documento y nombre obligatorios; teléfono, municipio, barrio/vereda, puesto y mesa opcionales. **Se prueba:** se guarda solo con documento, nombre y aceptación; se indican los datos opcionales pendientes.
15. **[MVP] Consultar puesto y mesa al registrar** — Buscar por documento; mostrar el resultado único para que quien registra lo confirme. Una respuesta ambigua o sin resultado no muestra una selección. **Se prueba:** un resultado único se confirma; varios resultados no se aplican.
16. **[MVP] Completar manualmente datos electorales** — Ante fallo, ausencia de resultado o datos parciales, dejar el registro pendiente y permitir al registrador completar municipio, barrio/vereda, puesto y mesa existentes. **Se prueba:** puede guardar el registro pendiente y completarlo; no se acepta un puesto o mesa inexistente.
17. **[MVP] Volver a consultar la API** — Permitir que los roles autorizados vuelvan a consultar un registro pendiente o incorrecto y confirmar el resultado antes de guardarlo. **Se prueba:** la nueva respuesta no reemplaza los datos hasta confirmarla.
18. **[MVP] Evitar documentos duplicados en línea** — Avisar y bloquear un segundo registro con el mismo documento en la campaña. **Se prueba:** el documento repetido no crea una segunda ficha.
19. **[MVP] Consultar y corregir simpatizantes** — Permitir a quien registró, su coordinador, candidato y jefe ver y corregir los campos permitidos. **Se prueba:** cada rol autorizado modifica el registro y un rol no autorizado no puede hacerlo.
20. **[MVP] Verificar o marcar inválido** — El líder asignado y su coordinador cambian el estado; inválido significa que la persona ya no apoya. **Se prueba:** el estado se ve en la lista y un inválido deja de contar para metas.
21. **[MVP] Retirar y conservar historial** — Permitir retiro por registrador, coordinador, candidato o jefe; conservar datos y excluirlo de metas. **Se prueba:** retirado ya no cuenta y sigue en la lista de gestión.
22. **[MVP] Reactivar un registro retirado** — Solo el coordinador supervisor puede hacerlo; vuelve a contar para metas. **Se prueba:** otros roles no pueden reactivarlo y el coordinador sí.
23. **[MVP] Definir metas de simpatizantes** — El jefe asigna una meta a cada coordinador y líder. **Se prueba:** puede crear y modificar una meta por persona.
24. **[MVP] Ver avance básico de metas** — Mostrar cantidades por líder y coordinador, excluyendo inválidos y retirados; incluir retirados reactivados. **Se prueba:** los totales cambian al actualizar esos estados.
25. Configurar fecha única de elección — El jefe fija la fecha y el candidato puede cambiarla. **Se prueba:** los roles ven la misma fecha vigente.
26. Registrar auditoría de cambios — Guardar quién y cuándo cambió datos importantes, incluida reasignación, retiro y asistencia. **Se prueba:** candidato y jefe pueden revisar un cambio con su autor y fecha.
27. Reasignar simpatizantes a otro líder — Solo el jefe reasigna; conservar registrador original y dar gestión al nuevo líder y su coordinador. **Se prueba:** el nuevo líder gestiona la ficha y el historial conserva el origen.
28. Liberar registros de cuentas bloqueadas — Mantener los simpatizantes y responsabilidades disponibles para reasignación; mientras no se reasignan, solo candidato y jefe pueden gestionarlos. **Se prueba:** bloqueo conserva los registros y limita su acceso como se definió.
29. Crear y asignar testigos a mesas — El jefe asigna cada testigo a una sola mesa dentro de sus municipios; una mesa no admite dos asignaciones vigentes. **Se prueba:** los conflictos de asignación se rechazan.
30. Registrar asistencia de testigos — Estados pendiente, asistió y no asistió; el coordinador y el jefe de campaña confirman y corrigen la asistencia. **Se prueba:** el testigo solo ve su puesto, mesa y estado; un coordinador puede actualizarlo.
31. Reasignar mesa tras una inasistencia — Al marcar no asistió, dejar la mesa disponible para otro testigo, conservando el resultado anterior. **Se prueba:** se asigna otro testigo a esa mesa y queda el historial.
32. Mostrar al testigo su lista de simpatizantes — Limitar su acceso a la lista correspondiente a su mesa. **Se prueba:** no ve simpatizantes de otras mesas ni otras funciones de gestión.
33. Marcar y deshacer el barrido — Líder asignado, coordinador, candidato, jefe y testigo pueden marcar o deshacer que un simpatizante activo y verificado votó. **Se prueba:** el estado se actualiza y puede deshacerse; inválidos y retirados no aparecen.
34. Calcular automáticamente votantes por mesa — Contar simpatizantes elegibles marcados como votantes; no permitir total manual. **Se prueba:** el total cambia al marcar o deshacer un voto.
35. Bloquear cambios electorales después de la elección — Antes y durante el día electoral se permite actualizar; después queda solo consulta. **Se prueba:** la fecha determina si se puede editar.
36. Mostrar resumen ejecutivo del candidato — Incluir metas, comparación territorial, cobertura y asistencia de testigos, barrido y totales automáticos. **Se prueba:** los indicadores reflejan los registros correspondientes.
37. Descargar reportes de campaña — Candidato y jefe descargan los datos completos; coordinador solo su zona. Incluir simpatizantes, estados, territorio, testigos y asistencia. **Se prueba:** cada descarga respeta el alcance del rol.
39. Usar datos ya cargados sin conexión — Permitir consulta de la información disponible previamente en el dispositivo. **Se prueba:** se puede abrir esa información sin internet y no aparece información que no se había cargado.
40. Registrar y editar simpatizantes sin conexión — Guardar cambios locales y reservar el documento en ese dispositivo hasta sincronizar. **Se prueba:** un segundo registro local del mismo documento se bloquea.
41. Registrar barrido y asistencia sin conexión — Guardar cambios locales para sincronizarlos al reconectar, respetando los permisos. **Se prueba:** las marcas quedan pendientes y aparecen en la campaña tras sincronizar.
42. Sincronizar y resolver duplicados desconectados — Al reconectar, validar documentos contra toda la campaña; si existe duplicado, avisar y permitir comparar y copiar información faltante al registro existente. **Se prueba:** no se crea duplicado y el usuario puede completar el registro existente.
43. Resolver cambios simultáneos — Aplicar el último cambio recibido, registrar quién y cuándo, y avisar cuando la sincronización detecta conflicto. **Se prueba:** el usuario ve el aviso y el historial identifica los cambios.

## En curso

_(Vacío: el Sprint 2 terminó y queda pendiente de tu prueba.)_

## Terminado

- **Admin global · conexión y consumo de la API electoral**
  14. **[MVP] Consultar y probar la API electoral** — El admin global configura la conexión y comprueba su funcionamiento y la respuesta, sin acceso a simpatizantes. **Se prueba:** puede guardar una conexión y ver su resultado de prueba, pero no abrir registros de campaña.
  38. Consultar uso de la API desde admin global — Mostrar total por campaña y, por usuario, únicamente nombre de usuario y cantidad de consultas. **Se prueba:** no se muestran documentos, resultados ni detalle de simpatizantes.
- **Sprint 2 · acceso, cuentas del equipo y territorios base**
  4. **[MVP] Iniciar sesión y cambiar contraseña temporal** — Aplicar inicio de sesión, unicidad de usuario y cambio obligatorio al primer acceso. **Se prueba:** un nombre de usuario repetido se rechaza y la contraseña temporal deja de servir tras cambiarla.
  5. **[MVP] Crear y administrar cuentas del equipo** — Candidato y jefe pueden crear, editar y bloquear coordinadores, líderes y testigos; el jefe puede restablecer contraseñas del equipo. **Se prueba:** cada acción funciona y una cuenta bloqueada no inicia sesión.
  6. **[MVP] Registrar el territorio de campaña** — Representar el departamento o municipio de alcance, municipios, barrios y veredas. **Se prueba:** se pueden consultar y seleccionar las ubicaciones dentro del alcance configurado.
  7. **[MVP] Asignar municipios a coordinadores** — El jefe asigna municipios; el candidato puede cambiar territorios. **Se prueba:** cada coordinador ve su asignación vigente.
  8. **[MVP] Asignar barrios y veredas a líderes** — Cada coordinador asigna líderes dentro de su municipio; el candidato puede cambiar asignaciones. **Se prueba:** la app impide asignar un líder a un territorio fuera del municipio de su coordinador.
- **Sprint 1 · configuración inicial**
  1. **[MVP] Definir una campaña única** — Guardar el nombre y si cubre un departamento o un municipio; impedir crear una segunda campaña en la misma instalación. **Se prueba:** al configurar el alcance, la app muestra solo la campaña definida.
  2. **[MVP] Crear la cuenta de candidato desde admin global** — El admin crea, bloquea y restablece la contraseña del único candidato. **Se prueba:** el candidato puede entrar con sus credenciales; bloqueado, no puede entrar.
  3. **[MVP] Crear la cuenta del jefe de campaña** — El candidato crea la única cuenta de jefe con nombre de usuario único y contraseña temporal. **Se prueba:** el jefe entra y debe cambiar esa contraseña la primera vez.

**Límite del MVP:** las tareas identificadas 1–24. El resto queda fuera de la primera versión útil.
