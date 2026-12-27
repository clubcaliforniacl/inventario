# Operación del sistema de inventario

Guía para mantener el sistema funcionando. No contiene claves: los tokens, la dirección del servidor y el archivo que lee el CRM se guardan fuera de este repositorio.

## Piezas

| Pieza | Dónde está | Quién la cambia |
|---|---|---|
| Página (pesaje, Panel, Recipientes) | Este repositorio, publicado con GitHub Pages | Se publica con `git push` |
| Servidor | Google Apps Script dentro de la planilla de inventario (`apps-script/Code.js`) | Se publica con el script privado `publicar.sh` |
| Lectura del CRM | Archivo privado `Contraste.js` (nunca en este repositorio) | Solo administración |
| Datos | La planilla de Google (hojas Procedimientos, Pesajes, Caja, …) | El servidor; administración en casos puntuales |

## Publicar un cambio

1. `npm test`: las pruebas tienen que pasar. También corren solas en GitHub con cada `push`.
2. Servidor: ejecutar `publicar.sh "X.Y.Z"` desde la carpeta privada. El script:
   - baja el código que está en Google y se detiene si alguien lo cambió a mano;
   - sube `Code.js` junto con el archivo privado;
   - lo vuelve a bajar para confirmar que quedó igual;
   - publica en **la misma dirección** de siempre, con `clasp deploy -i <id>`. Nunca se usa «Nueva implementación», porque desconecta las tablets.
3. Página: subir `PAG_VER` en `js/comun.js` y `?v=` en los tres `.html`, y luego `git push`.

La página y el servidor pueden tener versiones distintas. Cada uno acepta los pedidos del otro en su versión anterior.

## Respaldos

- **Todos los días a las 03:00**, el servidor copia todas las hojas a una de siete planillas: «Respaldo inventario · Lunes» … «Domingo». Así siempre hay una copia de cada uno de los últimos 7 días.
- **Antes de cambiar columnas**, al publicar una versión nueva, se hace además la copia «Antes de actualizar».
- El Panel (Hoy) muestra la fecha del último respaldo. Si pasa más de un día y medio sin respaldo, aparece una alerta en *Sistema*.
- **Para recuperar datos:** abrir la copia del día que sirve, en Google Drive, y copiar las filas que faltan a la planilla. No se reemplaza la planilla entera.

## Seguridad

- El PIN solo viaja al entrar. Después, la tablet usa una **llave temporal de 20 horas**, que el servidor guarda de forma que no se puede leer.
- Cambiar el PIN de alguien, o desactivarla, cierra sus sesiones en todos los equipos.
- **Intentos de PIN fallidos:**
  - 5 bloquean 5 minutos, 10 bloquean 1 hora y 15 bloquean 24 horas.
  - Cada bloqueo queda en Auditoría y aparece en el Panel, donde administración puede desbloquear.
- El servidor no acepta pedidos por dirección web (GET), salvo `ping` y `exportar`.
- Las páginas tienen una política de contenido (CSP): solo ejecutan código propio y solo se conectan con Google Apps Script.
- La cuenta dueña de la planilla debe tener **verificación en 2 pasos**.

## Si algo falla

| Síntoma | Qué hacer |
|---|---|
| «Equipo no autorizado» | El token del equipo cambió. Configure el equipo de nuevo, desde el botón de configuración del login. |
| «Su sesión venció» con registros por enviar | Que la persona dueña de esos registros entre con su PIN. Se envían solos. |
| «Demasiados intentos» | Esperar, o desbloquearla desde Panel → Hoy → Alertas → Sistema. |
| Registros «rechazados» | Quedan guardados en la tablet. Revíselos en el Panel antes de borrarlos. |
