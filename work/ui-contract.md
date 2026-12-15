# Contrato visual y de interacción · Sprint 1

- **Pantalla:** configuración inicial de Red Electoral para una sola campaña regional.
- **Personas:** admin global crea candidato; candidato elige alcance (departamento o municipio) y crea jefe de campaña.
- **Acción principal:** completar el paso actual y avanzar, guardando cada decisión en el servidor.
- **Orden del flujo:** primero el admin global crea al candidato; el candidato define el territorio y crea al jefe de campaña.
- **Orden visual:** barra de producto y sesión; título y progreso; formulario del paso; a la derecha una vista previa de territorio y cuentas (se apila en móvil).
- **Dirección:** interfaz minimalista inspirada en iOS, tipografía del sistema, fondos claros, superficies translúcidas discretas, foco azul y botones redondeados.
- **Anchos objetivo:** escritorio 1440 px y móvil 390 px; tabletas deben conservar el formulario en una columna y mover la vista previa debajo.
- **Errores:** el servidor muestra un mensaje concreto junto al formulario y conserva los valores ingresados para corregirlos.
- **Estado sin sesión:** formulario de inicio de sesión con explicación de acceso temporal.
- **Primer acceso:** cambio obligatorio de contraseña antes de acceder al rol.
- **Éxito:** mensaje de cuenta creada y estado siguiente; el servidor solo devuelve nombre de usuario y rol, nunca hashes ni contraseñas.
- **Datos de acceso:** nunca quedan guardados en el navegador; las contraseñas se derivan con sal y se almacenan como hashes en SQLite.
