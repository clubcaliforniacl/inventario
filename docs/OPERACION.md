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

**Antes de publicar:** `git pull`. Si otra conversación o persona publicó algo, `publicar.sh` se niega a seguir hasta tenerlo.

**Revisión de la página antes de `git push`** (las pruebas automáticas no miran la pantalla):

1. Abrir la página en modo demostración, en computador y a 393 px de ancho (como el teléfono de la tienda).
2. Entrar con un PIN correcto y con uno incorrecto. Mientras se revisa el PIN debe decir «Entrando…».
3. Pesaje: comenzar una apertura, registrar un envase, cortar internet, registrar otro y reconectar: la cola se envía sola.
4. Panel: la portada Hoy carga, las tarjetas abren su detalle, «Ver todas» y «Mostrar menos» funcionan.
5. Recipientes: la lista se ve y los botones responden.

La página y el servidor pueden tener versiones distintas. Cada uno acepta los pedidos del otro en su versión anterior.

## Respaldos

- **Todos los días a las 03:00**, el servidor copia todas las hojas a una de siete planillas: «Respaldo inventario · Lunes» … «Domingo». Así siempre hay una copia de cada uno de los últimos 7 días.
- **Antes de cambiar columnas**, al publicar una versión nueva, se hace además la copia «Antes de actualizar».
- El Panel (Hoy) muestra la fecha del último respaldo. Si pasa más de un día y medio sin respaldo, aparece una alerta en *Sistema*.
- **Para recuperar datos:** abrir la copia del día que sirve, en Google Drive, y copiar las filas que faltan a la planilla. No se reemplaza la planilla entera.

## Seguridad

- El PIN solo viaja al entrar. Después, la tablet usa una **llave temporal de 20 horas**, que el servidor guarda de forma que no se puede leer.
- **Sesión mantenida (0.24.0):** solo el administrador general puede marcar «Mantener mi sesión abierta en este equipo» al entrar. Dura 180 días en ese equipo. «Salir» la anula. Si se pierde un equipo, cambiar el PIN desde otro cierra esa sesión. No marcarla en equipos compartidos.
- **«Se acabó» (0.26.0):** cada producto marcado «Se acabó» en el pesaje aparece en Panel › Movimientos, con «Desactivar» o «Dejar activo». Para varios a la vez (0.28.0): marcar las casillas, o «Seleccionar todos», y tocar «Desactivar seleccionados». El aviso se quita solo si vuelve a haber contenido (pesaje, conteo o reposición). Reactivar: Recipientes › Mostrar inactivos. **Si llega stock de un producto inactivo (0.29.0)**, se reconoce igual y se reactiva solo al aprobar la entrada del CRM o al registrar la reposición: no hay que crear otro.
- **Últimos ingresos (0.25.0):** el servidor guarda las últimas 60 entradas con PIN (persona, hora, tipo de equipo, código del equipo y página). Las ve solo el administrador general en Panel → Hoy. Abrir una sesión que ya estaba iniciada no cuenta como ingreso.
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

## Aplicación instalable (0.22.0)

- **Botón ↻ Actualizar (0.29.1)**, arriba en el Panel: trae los cambios publicados y los datos al día sin cerrar la aplicación. Vuelve a la misma pestaña con los mismos filtros; lo escrito sin guardar se pierde.
- La página se puede instalar como aplicación: en Chrome (Android o computador), botón **Instalar app** de la barra o menú ⋮ › *Instalar aplicación*; en iPhone/iPad, Safari › Compartir › *Agregar a inicio*.
- Hay dos: **Inventario** (pesaje, para las tablets) y **Panel Club** (administración).
- `sw.js` guarda la página para abrirla sin internet. Siempre pide primero la versión de internet, así cada publicación llega sola. No toca los pedidos al servidor ni los envíos: de eso se encarga la cola de la página.
- Al publicar una página nueva, subir también `CACHE` en `sw.js`.

## Avisos por correo (0.22.0)

- Los envía el reloj de 5 minutos (`fotoStockCRM`, que llama a `avisosAutomaticos_`), desde la cuenta dueña de la planilla.
- **Efectivo:** desde las 9:30, una vez al día por sucursal con turno: si la apertura no se hizo, si no se contó el efectivo o si el conteo no cuadra con el cierre anterior (cualquier diferencia). Si a esa hora faltaba la apertura o el conteo, avisa eso una vez y sigue revisando: cuando se cuenta, avisa de nuevo solo si no cuadra.
- **Stock:** cada 15 minutos mira el stock del CRM de los productos del inventario: avisa los agotados y los que tienen menos de 5 g. Una vez por producto; si se repone y vuelve a bajar, avisa de nuevo. Si el correo no se pudo enviar, lo reintenta a los 15 minutos.
- **A quién:** lo elige solo el dueño del efectivo en *Panel › Hoy › Avisos por correo* (hasta 5 correos), con botón de prueba.
- **Permiso de Google:** la primera vez hay que abrir el editor de Apps Script, elegir la función `autorizarAvisos` y tocar *Ejecutar*. Google pide el permiso para enviar correos. Sin eso no sale ningún correo.
- Auditoría anota cada aviso enviado, sin montos.
- **Comparación con el CRM (0.27.0):** lo vendido incluye los pedidos online confirmados, despachados o entregados (no los pendientes ni anulados) y las ventas con descuento («Producto (-$8.500)», «Producto (-100%)»). Un pedido ya descontado en el CRM que sigue en el frasco no se marca como diferencia. Rige desde la fecha que fija el módulo privado; lo anterior no se recalcula.
