# Backend AppMovil

API REST con FastAPI y SQLAlchemy. El punto de entrada es `app.main:app` y
las rutas están bajo `/api/v1`.

## Login de empleados Kactus

`POST /api/v1/auth/login` recibe únicamente `identificacion` (cédula) y
`password`. Para operadores, `password` es el código asignado en Kactus; para
usuarios administrativos, es la contraseña creada durante el registro.
El backend busca a la persona en `"DW_SUMA"."DimEmpleados"` por identificación
y usa el tipo de documento devuelto por Kactus para verificar la cuenta
administrativa. Solo permite el acceso cuando `IndicadorActividad` es `A`.

Ejemplo:

```json
{
  "identificacion": "1080017116",
  "password": "23099412"
}
```

- Credenciales que no coinciden: `401` con `Credenciales incorrectas.`
- Cuenta bloqueada por fallos o actividad inusual: `423` con el motivo y
  `Retry-After` cuando aplica.
- Empleado inactivo: `403` con `El empleado no está activo en Kactus.`
- Base de datos no disponible: `503` con un mensaje que no expone consultas ni
  credenciales.

### Creación de cuentas y protección del login

El registro público está deshabilitado. Los endpoints antiguos
`POST /api/v1/auth/validate-registration` y
`POST /api/v1/auth/register-password` responden `410 Gone` con la indicación
de solicitar la cuenta al área administrativa. Las cuentas administrativas se
crean manualmente por el procedimiento interno autorizado.

El login bloquea una identidad tras 3 contraseñas incorrectas dentro de 15
minutos y mantiene el bloqueo durante 15 minutos. Los valores se configuran
con `LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_FAILURE_WINDOW_MINUTES` y
`LOGIN_LOCK_MINUTES`. Un login correcto reinicia el contador. Las sesiones
Bearer existentes también quedan rechazadas mientras la cuenta esté bloqueada.

Una cuenta administrativa que ya creó 10 tareas en el último minuto no puede
crear una undécima; se bloquea durante 60 minutos y también se rechazan sus
sesiones activas. Los umbrales se configuran con `TASK_BURST_MAX_CREATIONS`,
`TASK_BURST_WINDOW_MINUTES` y `TASK_BURST_LOCK_MINUTES`. El bloqueo se registra
en `"DW_CONFIG".app_security_controls`; los bloqueos por actividad inusual deben
investigarse antes de desbloquearlos.

El rol `rol_id = 0` está reservado para Super Admin. Solo este rol puede usar
la opción **Desbloqueo de cuenta** para consultar bloqueos, desbloquear cuentas
o bloquear una cuenta durante 15 minutos. Los cambios quedan en
`"DW_CONFIG".app_security_events`, junto con el administrador que los realizó
y su IP cuando el proxy confiable la proporcione. Las verificaciones de rol se
hacen en la API; ocultar el menú no es un control de acceso.
El DBA debe asignar `rol_id = 0` manualmente a la cuenta autorizada después de
aplicar la migración 014; no se habilita el registro público. El menú también
incluye **Cambiar Contraseña** para el rol 0: consulta y cambia únicamente
cuentas administrativas existentes, valida que no sean operadores y exige
una contraseña de seis dígitos con confirmación. Cada cambio se audita en
`app_security_events` sin guardar la contraseña en los logs.

El Super Admin también dispone de **Crear usuario**. Solo se pueden registrar
empleados activos que todavía no tienen usuario ni código de operador. Los
operadores sin código requieren confirmación y reciben el rol `rol_id = 3`;
los roles `1` (Admin) y `2` (Administrativo) son para personal administrativo.
Si Kactus ya asignó código de operador, la persona debe iniciar sesión con su
identificación y ese código como contraseña. La contraseña inicial de las
cuentas sin código se forma con los últimos seis dígitos de la identificación,
y el alta queda auditada en `app_security_events`.

Los inicios de sesión exitosos incluyen su IP en
`"DW_CONFIG".app_login_audit.ip_address`. La API confía en `X-Real-IP` solo si
la conexión inmediata proviene de un rango configurado en
`TRUSTED_PROXY_CIDRS`. Configure el CIDR más estrecho posible (idealmente la IP
interna del proxy con `/32`), no toda la red privada Docker; sin configuración
se guarda la IP del peer y se ignora `X-Real-IP`. Evite exponer la API
directamente al público. Una consulta de auditoría:

```sql
SELECT identificacion, codigo_operador, ip_address, client_type, user_agent,
       login_at
FROM "DW_CONFIG".app_login_audit
ORDER BY login_at DESC;
```

Aplicar `sql/019_login_audit_client_metadata.sql` para crear `client_type` y
`user_agent`. La API clasifica como `movil` los User-Agent que contienen
`PortalOperadores/`, como `web` los User-Agent de navegador y como
`desconocido` los demás. El User-Agent se conserva completo (hasta 1024
caracteres) para identificar navegador/versión o la versión declarada por la
app. Ambos valores son metadatos declarados por el cliente y sirven para
auditoría, no para autorizar operaciones.

En producción, agregue `TRUSTED_PROXY_CIDRS` a `backend/.env` con la IP/CIDR
del peer que aparece como cliente inmediato en los logs del API (el valor
exacto debe comprobarse después de recrear el contenedor). Para el despliegue
actual se observó `172.24.0.1`; si se confirma que ese es exclusivamente el
proxy/gateway que reenvía solicitudes, use `TRUSTED_PROXY_CIDRS=172.24.0.1/32`.
Restrinja además el puerto publicado del API para que solo el proxy inverso
pueda acceder: de lo contrario, un cliente que alcance el API por fuera del
proxy podría falsificar `X-Real-IP`. Reinicie el servicio API tras cambiar el
`.env` y confirme que el valor está presente dentro del contenedor sin mostrar
el resto de secretos:

```sh
docker compose exec api sh -lc 'echo "TRUSTED_PROXY_CIDRS=$TRUSTED_PROXY_CIDRS"'
```

La IP registrada se toma de `X-Real-IP` únicamente cuando el peer inmediato
está en `TRUSTED_PROXY_CIDRS`; si no, se registra el peer, como medida contra
suplantación de cabeceras.

Los límites por identidad no sustituyen un límite de solicitudes por IP en el
proxy/WAF. Configure también protección de tasa para `/api/v1/auth/login`,
revise alertas del proxy y no confíe en un `X-Forwarded-For` enviado por el
cliente sin validar que lo establezca un proxy confiable.

Para consultar bloqueos activos:

```sql
SELECT tipo_documento, identificacion, failed_login_attempts,
       lock_reason, bloqueado_en, locked_until
FROM "DW_CONFIG".app_security_controls
WHERE locked_until > CURRENT_TIMESTAMP
ORDER BY bloqueado_en DESC;
```

El vencimiento libera el acceso automáticamente. Un administrador de base de
datos puede levantar un bloqueo antes de tiempo después de verificar el caso:

```sql
UPDATE "DW_CONFIG".app_security_controls
SET failed_login_attempts = 0,
    failed_login_window_started_at = NULL,
    locked_until = NULL,
    lock_reason = NULL,
    actualizado_en = CURRENT_TIMESTAMP
WHERE tipo_documento = 'CC' AND identificacion = 'IDENTIFICACION';
```

En el inicio de sesión, tanto operadores como usuarios administrativos envían
los mismos dos campos: `identificacion` y `password`. El backend determina el
método de autenticación según si Kactus tiene un `Codigo` asignado al empleado.

La respuesta exitosa contiene `access_token`, `token_type`, `expires_in` y el
objeto `empleado` con `Codigo`, `TipoDocumento`, `Identificacion`,
`NombreCompleto`, `FechaIngreso`, `Cargo` y `EstadoEmpleado`.

El JWT usa HS256 y contiene `sub` (la identificación), `TipoDocumento`,
`Identificacion`, `iat` y `exp`. **No incluye `Codigo`**: el código es también
la contraseña y los JWT firmados no están cifrados. Para los operadores, la
respuesta incluye `Codigo` según el contrato; para los administrativos es
nulo. El cliente no debería guardar el código ni escribirlo en logs.

Las demás rutas bajo `/api/v1` requieren
`Authorization: Bearer <access_token>`. El login es público.

### Seguimiento de tareas creadas

Los usuarios activos con `rol_id` 1 (administración) o 2 (operación) pueden
consultar exclusivamente las tareas que crearon:

- `GET /api/v1/tareas/creadas`: lista de tareas creadas por la identidad
  autenticada.
- `GET /api/v1/tareas/creadas/{id}`: detalle, novedades relacionadas y
  evidencias registradas.
- `PATCH /api/v1/tareas/creadas/{id}/cerrar`: marca como `CERRADO` el estado de
  una tarea
  creada por el usuario autenticado.

El cierre administrativo marca la tarea `CERRADO`. El operador asignado puede
marcarla `COMPLETADA` después de cargar evidencias; esa acción muestra un aviso
de que Operaciones validará la evidencia antes de cerrar la novedad en SICO.

## Configuración y ejecución

1. Instalar dependencias: `pip install -r requirements.txt`.
2. Copiar `.env.example` a `.env`.
3. Los logs se guardan en `logs/YYYY-MM-DD.log`; configure `LOG_DIR` para
   cambiar la carpeta. Se agrega al archivo de la fecha local del servidor,
   incluso después de reiniciar la aplicación. Se guardan los logs de la API,
   incluyendo los accesos y errores de Uvicorn. No se registran los valores
   enviados como cédula ni código en los intentos de login.
4. Para una instalación nueva, aplicar `sql/001_create_usuarios_app.sql`. Si
   `public.usuarios_app` ya fue creada con la versión anterior, aplicar
   `sql/002_add_usuario_app_id.sql`; migra la tabla existente al esquema
   `"DW_CONFIG"`, añade el consecutivo y mantiene la unicidad de tipo/número
   de identificación. Para notificaciones Expo, aplicar además
   `sql/003_create_expo_push_notifications.sql`. Para habilitar tareas,
   aplicar `sql/004_create_tareas_operador.sql` y luego
   `sql/005_task_assignment_roles.sql`, `sql/006_add_closed_task_state.sql` y
   `sql/007_task_status_push_events.sql` para notificar cambios de estado.
   Aplicar `sql/008_backfill_usuario_roles.sql` para completar roles de
   usuarios ya registrados, `sql/009_task_novelty_references.sql` y finalmente
   `sql/010_push_novedades_y_vistas.sql` para el sondeo por categoría y las
   lecturas. Al migrar una instalación existente a la fuente ICO de SICO,
   aplicar también `sql/011_ico_desde_novedades_sico.sql` antes de desplegar el
   worker actualizado. Aplicar también `sql/012_login_audit.sql` para registrar
   los inicios de sesión exitosos, `sql/013_account_security_controls.sql`
   para los bloqueos temporales y `sql/014_security_admin_and_login_ips.sql`
   para el rol Super Admin, IP y eventos de bloqueos manuales, y
   `sql/015_administrative_password_change_audit.sql` para auditar cambios de
   contraseña, `sql/016_super_admin_user_creation_and_operator_role.sql` para
   habilitar el rol 3 y auditar altas, y `sql/017_fix_security_event_legacy_constraint.sql`
   para retirar una restricción antigua que puede bloquear la auditoría de altas.
   Aplicar las migraciones 013 a 017 antes de desplegar la
   nueva API: las rutas autenticadas rechazan solicitudes si no pueden consultar
   la tabla de controles de seguridad.
   Ejecutar los scripts con el
   proceso de despliegue/DBA; la API no aplica DDL al iniciar.
5. Configurar `DATABASE_URL` para la instancia PostgreSQL que contiene
   `"DW_SUMA"."DimEmpleados"`, `"DW_SUMA"."FactNovedadesSico"` y
   `"DW_CONFIG".usuarios_app` y las tablas Expo. La cuenta runtime debe tener
   `USAGE` en los esquemas `"DW_SUMA"` y `"DW_CONFIG"`, `SELECT` en las tablas
   SUMA, `SELECT`/`INSERT` en `"DW_CONFIG".usuarios_app` y
   `SELECT`/`INSERT` en `"DW_CONFIG".app_login_audit`,
   `SELECT`/`INSERT` en `"DW_CONFIG".app_security_events` y
   `SELECT`/`INSERT`/`UPDATE` en `"DW_CONFIG".app_security_controls`, así como
   `SELECT` en `"DW_OPERACIONAL".tareas_operador` para medir el ritmo de creación.
   La migración debe crear un índice en tareas y requiere permisos DDL. Además,
   `SELECT`/`INSERT`/`UPDATE` en las tablas `expo_push_*` y
   `SELECT`/`INSERT`/`UPDATE`/`DELETE` en `"DW_CONFIG".novedades_vistas`; también
   requiere `USAGE`/`SELECT` en la secuencia
   `"DW_CONFIG".app_login_audit_id_seq`,
   `"DW_CONFIG".app_security_events_id_seq` y en las secuencias
   `"DW_CONFIG".expo_push_outbox_id_seq` y
   `"DW_CONFIG".expo_push_novelty_events_id_seq`. La creación inicial requiere permisos
   DDL para DBA. Codifique los caracteres reservados de la URL.
6. Configurar `JWT_SECRET_KEY` con al menos 32 bytes aleatorios; por ejemplo:
   `python -c "import secrets; print(secrets.token_urlsafe(64))"`.
7. Para permitir conexiones desde un teléfono en la misma red Wi-Fi, iniciar
   localmente con `uvicorn app.main:app --reload --host 0.0.0.0 --port 8000`.
   Autorice el puerto TCP 8000 en el Firewall de Windows para la red privada.
   La URL configurada en la app debe usar la IPv4 del computador, no
   `localhost`.
8. Para solicitudes desde el navegador, configure `CORS_ORIGINS` como una
   lista separada por comas de los orígenes autorizados (dominio y puerto, sin
   rutas como `/api-movil`). El valor local
   predeterminado permite `http://localhost:8081` y
   `http://127.0.0.1:8081`; en producción, agregue el origen HTTPS del frontend
   publicado. No use `*` para una app que envía credenciales o tokens.

En Docker Compose, `DATABASE_URL` debe apuntar a una dirección alcanzable desde
el contenedor (no `localhost` para una base que se ejecuta en el host). Compose
no crea una base PostgreSQL local: conecta la API a la base Kactus existente.
El directorio `logs` del proyecto se monta en el contenedor para conservar los
archivos. Inicie con `docker compose up --build`.

En producción, use HTTPS, limite la frecuencia de intentos de login en el
proxy/API gateway y use una cuenta de base de datos con permisos mínimos:
`SELECT` sobre `"DW_SUMA"."DimEmpleados"` y
`"DW_SUMA"."FactNovedadesSico"`, `USAGE` en `"DW_CONFIG"` y
`SELECT`/`INSERT` sobre `"DW_CONFIG".usuarios_app`, y los permisos sobre las
tablas Expo indicados arriba. La cuenta que aplica las migraciones debe estar
separada y tener el permiso DDL requerido.
El código de acceso se devuelve en el perfil de operadores porque así lo
requiere el contrato; la aplicación móvil no debe persistirlo ni escribirlo
en logs.

### Consulta de novedades

`POST /api/v1/novedades/consultar` requiere un token Bearer de un operador y
recibe su código en el cuerpo (no en la URL, ya que el código también
se usa como contraseña):

```json
{
  "codigo_operador": "809772"
}
```

El código debe corresponder al usuario identificado por el token. La respuesta
incluye las novedades y su cantidad para que el frontend pueda mostrar el
contador sin recalcularlo:

El campo opcional `categoria` acepta `ico`, `inasistencias`, `danos`, `isv` o `todas`
(valor predeterminado para mantener compatibilidad). ICO consulta
FactNovedadesSico con grupo `Hallazgo`, `Incumplimiento`, `Incluplimiento` o
`Incumplimiento.` y estado `PEOCESO` o `PROCESO`. Une opcionalmente FactICO por
código y fecha extraída de su descripción, excluyendo el tipo `I5025`, para
conservar el tipo ICO original cuando está disponible;
la identificación, fecha, grupo, subgrupo, descripción y estado salen de
FactNovedadesSico. El código de operador se obtiene del perfil autenticado, no
se limita al código usado en un ejemplo.
Inasistencias consulta FactNovedadesSico con grupo que contiene
`Inasistencia` y estado `PEOCESO` o `PROCESO`. Daños operativos consulta
esa misma tabla con grupo que coincide con `DA(Ñ|N|Ã)` y los mismos estados.
ISV consulta accidentes cuyo grupo no coincide con ese patrón de daños y
esté en uno de esos estados. ISV y daños
incluyen vehículo y ruta. El total suma los conteos de las cuatro categorías;
si un registro coincide con varias categorías, cuenta en cada una.
Las consultas por categoría incluyen `Vista`: al abrir un detalle la app llama
a `POST /api/v1/novedades/vistas` con `categoria` e `id_novedad`. El servidor
obtiene el operador del JWT y solo marca registros pertenecientes a él. El
contador del icono suma únicamente las novedades no vistas de esas cuatro
categorías, no las tareas. Las vistas son compartidas por los dispositivos del
operador; una reasignación detectada restablece la vista del nuevo destinatario.

```json
{
  "total": 1,
  "novedades": [
    {
      "IdNovedad": 123,
      "FechaNovedad": "2026-10-19T08:30:00",
      "Codigo": 809772,
      "TipoNovedad": "OPERATIVA",
      "Grupo": "OPERACIÓN",
      "Subgrupo": "VEHÍCULO",
      "Novedad": "EJEMPLO",
      "Descripcion": "Descripción de ejemplo",
      "Estado": "PROCESO"
    }
  ]
}
```

Para la categoría predeterminada `todas`, se filtra por `"DW_SUMA"."FactNovedadesSico"."Codigo"` (ignorando espacios
alrededor del código) y se incluyen filas cuyo estado sea nulo, `PEOCESO` o
`PROCESO`, sin distinguir mayúsculas ni espacios alrededor del estado. Si no
hay novedades, `total` es `0` y `novedades` es una lista vacía.
La app actualiza esta consulta cada 5 segundos mientras está abierta y permite
forzar la actualización al deslizar hacia abajo. El cliente también cierra la
sesión al alcanzar `expires_in` o cuando una ruta autenticada responde `401`;
el usuario debe iniciar sesión nuevamente.

### Tareas asignadas y evidencias

Las tareas las crea y asigna únicamente personal con rol administrativo.
Antes de habilitar esta función, aplique `sql/004_create_tareas_operador.sql`
y `sql/005_task_assignment_roles.sql`. Para la asignación por categoría,
aplique también `sql/009_task_novelty_references.sql` antes de desplegar este
backend; la migración conserva las tareas existentes. La tabla queda en
`"DW_OPERACIONAL".tareas_operador` y filtra `operador_id` por el código
numérico (`Codigo`) del operador autenticado. El token del cliente no permite
elegir otro operador.

Endpoints autenticados:

- `GET /api/v1/tareas/asignacion/operadores?buscar=...`: busca operadores
  activos por código o identificación (roles 1 y 2).
- `GET /api/v1/tareas/asignacion/operadores/{codigo}/novedades`: lista sus
  novedades abiertas.
- `GET /api/v1/tareas/asignacion/novedades/{id}`: busca una novedad abierta y
  devuelve también el operador al que pertenece.
- `GET /api/v1/tareas/asignacion/operadores/{codigo}/novedades-disponibles`:
  lista los ICO, las inasistencias y los daños operativos del operador con
  los mismos filtros que la consulta de novedades.
- `GET /api/v1/tareas/asignacion/novedades/buscar/{id}`: devuelve todas las
  coincidencias de esas categorías con ese ID y su operador, para poder
  elegir cuando el mismo número exista en varias fuentes.
- `GET /api/v1/tareas/asignacion/tipos`: lista los tipos activos.
- `POST /api/v1/tareas/asignacion` (rol administrativo 1): crea la tarea para un operador y una o
  varias novedades. Para identificar la fuente, envíe además de `novedades_ids`
  `novedades_referencias`, una lista de objetos con `categoria` (`ico`,
  `inasistencias` o `danos`) e `id_novedad`. Las referencias se validan contra el
  operador y los filtros vigentes. Los IDs antiguos sin categoría siguen
  utilizando la validación SICO anterior. ISV no se incluye en la búsqueda
  ni en la asignación de tareas.
- `GET /api/v1/tareas`: lista las tareas asignadas al operador autenticado.
- `GET /api/v1/tareas/resumen/activas`: cuenta las tareas del operador cuyo estado
  no sea `CERRADA` ni `CERRADO`; se usa en el mensaje de bienvenida.
- `GET /api/v1/tareas/{id}`: devuelve detalle y metadatos de evidencias.
- `GET /api/v1/tareas/{id}/evidencias/{nombre}`: entrega un archivo solo si
  pertenece a una tarea del operador autenticado.
- `POST /api/v1/tareas/{id}/evidencias`: recibe archivos multipart en el campo
  `files` y un `captured_at` (ISO 8601), `latitude` y `longitude` por archivo,
  repetidos en el mismo orden. Los tres metadatos son obligatorios. Acepta
  JPG, PNG, WebP, HEIC, MP4 y MOV; máximo 12 fotos y 2 videos por tarea, con
  1536 MiB combinados por solicitud. Valida extensión, tipo declarado, firma y duración.
  Cada nueva evidencia guarda `ubicacion` con el formato
  `Longitud -74.15112735809976, latitud 4.557637758636031`; las evidencias
  anteriores sin coordenadas almacenadas devuelven `ubicacion: null`.
- `PATCH /api/v1/tareas/{id}/estado`: permite pasar a `EN_PROCESO` o
  `COMPLETADA`. Subir evidencia cambia automáticamente una tarea
  `PENDIENTE` a `EN_PROCESO`; completarla exige 12 fotografías y 2 videos y no
  permite reabrirla.

Las evidencias se guardan en archivos, nunca en PostgreSQL. Configure
`EVIDENCIAS_PATH` con la raíz accesible por la cuenta del servidor; la API crea
`EvidenciasAppMovil/{identificacion_operador}/Tarea-{id}-Novedad.{ids}/` y escribe nombres únicos
seguros. Si hay varias novedades, sus números se separan con puntos, por ejemplo
`Tarea-3-Novedad.543424.543425`. Las evidencias anteriores siguen disponibles en
su carpeta original. En ejecución directa sobre Windows, el valor de `.env` puede ser
`EVIDENCIAS_PATH=\\172.20.10.32\web`. La cuenta del proceso necesita permisos
de lectura/escritura sobre el recurso compartido.

El servidor incrusta el código del operador autenticado, la fecha y hora y las
coordenadas en el contenido antes de guardar: procesa
fotografías con Pillow (incluyendo HEIC/HEIF mediante pillow-heif) y videos con
FFmpeg. Las fotos se normalizan a JPEG y los videos a MP4; los originales no se
conservan. Docker instala FFmpeg y la fuente DejaVu. En ejecución directa fuera
de Docker también deben instalarse FFmpeg con el filtro `drawtext`, fuentes
DejaVu y las dependencias Python de `requirements.txt`. La app toma evidencias
con cámara y requiere permiso de ubicación para cada captura. La fecha y las
coordenadas provienen del dispositivo y no constituyen una prueba independiente
de autenticidad; la fecha se muestra en la zona `America/Bogota`. Los archivos
guardados anteriormente no se modifican. Los clientes anteriores deben
actualizarse para enviar los metadatos requeridos. Antes de subir, la app muestra
una vista previa de los datos de la marca; esta se incrusta en la fotografía o
el video al subir la evidencia, también desde navegadores móviles. Abra la
evidencia subida para verla a tamaño completo.

La cámara y ubicación web requieren HTTPS o localhost; la grabación web requiere
un navegador que admita MP4 con MediaRecorder. En móvil se requiere una nueva
compilación con los permisos de cámara, micrófono y ubicación. Los videos no
pueden superar tres minutos. En móvil, tanto la foto como el video abren la
cámara del sistema, cuyos controles y visualización del tiempo dependen del
dispositivo. La app solicita un máximo de tres minutos y valida la duración
devuelta; el servidor también la valida, ya que algunas cámaras Android pueden
ignorar el límite solicitado. En web, la cámara integrada muestra el tiempo
de grabación y el cambio de cámara depende de la compatibilidad del navegador.
Si se usa un proxy o gateway delante de la API, configure su límite de cuerpo
por encima de 1536 MiB para incluir la sobrecarga multipart y revise sus tiempos
de espera. Los videos grandes requieren suficiente espacio temporal y tiempo
de carga y procesamiento; si dos videos superan el límite, súbalos por separado.

Docker corre Linux y no puede usar directamente una ruta UNC de Windows. Monte
el recurso SMB en el host/container y configure, por ejemplo,
`EVIDENCIAS_HOST_PATH=/ruta/montada/en/el/host` y
`EVIDENCIAS_CONTAINER_PATH=/mnt/evidencias`; Compose monta esa raíz en la API.
`EVIDENCIAS_HOST_PATH` es la ruta del host para el bind mount y tiene prioridad;
si no se define, Compose usa `EVIDENCIAS_PATH` como ruta de origen del montaje.

Si el host ya tiene montada con SSHFS la carpeta `EvidenciasAppMovil` en
`/mnt/evidencias_appmovil`, use esa misma ruta en ambos lados del contenedor:

```dotenv
EVIDENCIAS_HOST_PATH=/mnt/evidencias_appmovil
EVIDENCIAS_CONTAINER_PATH=/mnt/evidencias_appmovil
```

La ruta dentro del contenedor debe existir y mostrar las carpetas de los
operadores directamente. Compruébelo con
`docker compose exec api sh -lc 'echo "$EVIDENCIAS_PATH"; ls -la "$EVIDENCIAS_PATH"'`.
Si el montaje SSHFS se levantó después del contenedor, recréelo después de
montar el volumen para que Docker vea el sistema de archivos.
La ruta del host debe ser accesible por Docker. En Windows, comparta/mapee el
recurso SMB para Docker Desktop o ejecute la API directamente con una cuenta que
tenga permiso de escritura en `\\172.20.10.32\web`.
La ruta dentro del contenedor debe existir y tener permisos para el usuario
del proceso.

La migración de tareas agrega `rol_id` a `"DW_CONFIG".usuarios_app`: `1`
corresponde a administración y `2` a operaciones. El valor queda nulo al
registrar una cuenta y debe ser asignado por un administrador de base de datos.
La API vuelve a consultar el rol en cada operación de asignación; el ocultamiento
del menú en el cliente no es el control de acceso.

Ejemplo para habilitar una cuenta administrativa en operaciones:

```sql
UPDATE "DW_CONFIG".usuarios_app
SET rol_id = 2
WHERE tipo_documento = 'CC'
  AND identificacion = '<identificacion>';
```

`sql/005_task_assignment_roles.sql` crea `"DW_CONFIG".tipos_tareas` y carga
Capacitación, Actividad recreativa y Exposición. La tabla de tareas usa su
`id` identity como consecutivo y `novedades_ids` JSONB para relacionar una o
varias novedades. El outbox Expo existente también recibe los avisos de tareas.
La cuenta runtime requiere `USAGE` en `"DW_OPERACIONAL"` y
`SELECT`/`INSERT`/`UPDATE` en `"DW_OPERACIONAL".tareas_operador`; además,
`USAGE`/`SELECT` en la secuencia
`"DW_OPERACIONAL".tareas_operador_id_seq`,
`SELECT` en `"DW_CONFIG".tipos_tareas`, `SELECT`/`UPDATE` en
`"DW_CONFIG".usuarios_app` y `SELECT`/`INSERT`/`UPDATE` en las tablas Expo
afectadas. Mantenga los permisos DDL en la cuenta DBA separada. La aplicación
no aplica migraciones al iniciar.

La pantalla **Asignación de tareas** está disponible solo para cuentas con `rol_id`
1. Permite buscar operadores por código/identificación o una novedad por
ID, asociar una o varias novedades abiertas, elegir el tipo de tarea y crearla
en estado `PENDIENTE`. Si el operador tiene tokens Expo activos, el envío se
encola en `expo_push_outbox`; el proceso `push-worker` debe estar ejecutándose
para entregarlo. Los datos de la notificación abren la sección Tareas de la
app.
Cuando el operador completa una tarea, el aviso se envía al usuario creador
con rol `1` o `2` y solicita revisar las evidencias y cerrar en SICO las
novedades relacionadas; al tocarlo, abre Tareas creadas. Al cerrar la tarea,
el aviso se envía al operador y abre Tareas.

La creación y el cierre encolan una entrega por token activo y evento en la
misma transacción que el cambio de tarea. Si no hay tokens activos, no se crea
una entrega para ese evento ni se recupera automáticamente al registrar el
dispositivo después: la asignación lo advierte en pantalla y el cierre deja una
advertencia en el log. La restricción por tarea, dispositivo y evento evita
duplicados en la cola, sujeta a la limitación de entrega de Expo indicada abajo.
Si falla el sondeo de novedades, el worker registra el error y sigue intentando
procesar las entregas de tareas ya encoladas.

### Registro de dispositivos y notificaciones Expo

El cliente obtiene el token mediante `expo-notifications` y usa los endpoints
autenticados siguientes. La identidad se extrae del JWT; no se acepta una
identificación ni código de operador del cliente para asociar el dispositivo.
Solo los operadores activos con código numérico positivo pueden registrar
tokens. También pueden registrar dispositivos los usuarios activos con rol
administrativo `1` o `2`, para recibir avisos de las tareas que asignaron.

Registrar/actualizar el token del dispositivo:

```http
POST /api/v1/novedades/push-tokens
Authorization: Bearer <access_token>
Content-Type: application/json
```

```json
{
  "expo_push_token": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]",
  "plataforma": "ios"
}
```

Respuesta `200`: `{"registrado": true}`. `plataforma` acepta `ios` o
`android`. El servidor valida el formato Expo, guarda el token cifrado con
Fernet y usa un hash SHA-256 para buscarlo/deduplicarlo; no escribe el token
en logs.

Al cerrar sesión, desactivar el token:

```http
DELETE /api/v1/novedades/push-tokens
Authorization: Bearer <access_token>
Content-Type: application/json
```

```json
{
  "expo_push_token": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]"
}
```

Respuesta `200`: `{"desactivado": true}` si pertenecía a esa identidad y se
desactivó; `false` si no estaba activo. Las entregas pendientes de ese
dispositivo se cancelan.

Configure en API y worker:

- `EXPO_PUSH_TOKEN_ENCRYPTION_KEY`: clave Fernet generada con
  `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.
  Guárdela como secreto, no en el repositorio. Cambiarla requiere que los
  dispositivos vuelvan a registrar sus tokens.
- `EXPO_ACCESS_TOKEN`: opcional; agréguelo si el proyecto Expo exige
  autenticación de servidor a Expo.
- `EXPO_POLL_INTERVAL_SECONDS`: intervalo del worker; predeterminado `5`.
- `EXPO_POLL_BATCH_SIZE`: máximo de entregas por ciclo, de `1` a `100`;
  predeterminado `100`.

En Docker Compose, iniciar el proceso durable independiente de la API con
`docker compose up -d --build api push-worker`. Para otros despliegues, ejecutar
`python -m app.worker` como proceso worker supervisado. Puede haber varias
instancias: un advisory lock transaccional de PostgreSQL serializa la detección
y `FOR UPDATE SKIP LOCKED` más leases reclaman el outbox entre workers. El
estado de inicialización, las novedades vistas y cada entrega/reintento quedan
persistidos en `"DW_CONFIG"`; no se usa `BackgroundTasks` ni una tarea dentro
de cada proceso API.

El primer sondeo crea un snapshot de las novedades que ya estaban abiertas y
las marca históricas sin enviar push. Al actualizar una instalación existente,
la primera inicialización de categorías conserva el histórico SICO. La
migración 011 reclasifica en el snapshot las filas ICO activas de SICO antes
del worker nuevo, para evitar reenvíos por el cambio de fuente. Los sondeos
posteriores detectan filas nuevas,
cambios de operador o categoría, crean un evento por fuente/ID/revisión y una
entrega por evento/dispositivo y reintentan fallos transitorios con espera
exponencial. Los IDs de ICO y SICO se distinguen incluso si coinciden. El
worker consulta los receipts de Expo y
desactiva tokens cuando Expo responde `DeviceNotRegistered`; consulta los
receipts a partir de los 15 minutos y deja la entrega como fallida tras 10
reintentos del receipt.

El worker clasifica ICO, ISV, Inasistencias y Daños operativos con los filtros
de sus consultas. Si una fila SICO coincide con varias categorías, genera un
solo push con prioridad ISV, daños, inasistencias e ICO. Una restricción única evita
encolar dos veces el mismo evento y dispositivo, sujeto a la ventana de
duplicación de Expo descrita abajo.

La tabla SUMA consultada no expone aquí un evento/CDC ni una marca de inserción
o actualización. El mecanismo escanea las novedades abiertas cada intervalo:
recupera tras reinicios las que sigan abiertas, pero una novedad que se abra y
cierre entre dos sondeos puede no notificarse. El primer sondeo también define
el límite histórico; cualquier fila abierta antes de ese snapshot se silencia.
Además, Expo no ofrece una clave de idempotencia para el envío: si Expo acepta
un push y el proceso cae antes de persistir el resultado, el reintento puede
duplicarlo (entrega al menos una vez). Para garantizar cada transición y
eliminar esa ventana de duplicación se necesitaría un evento/outbox en el
sistema que escribe SUMA y soporte de idempotencia del proveedor. El escaneo
periódico completo debe revisarse con DBA contra el volumen e índices de la
tabla Fact. ISV compara el código numérico directamente, como la consulta
original, para que PostgreSQL pueda utilizar un índice existente por código.
Antes de crear índices adicionales, examine `EXPLAIN (ANALYZE, BUFFERS)` con
datos representativos y los índices existentes, considerando el estado y el
orden por fecha/ID. La app
mantiene la caché compartida de React Query y consulta las cuatro categorías
en paralelo cada 5 segundos; ISV añade una petición por actualización.
El estado de detección supone una sola combinación de operador y categoría por
fuente/ID en cada sondeo. Antes del despliegue el DBA debe comprobar ese
invariante: si un mismo ID tiene combinaciones distintas simultáneamente, el
`UPSERT` puede fallar y detener el sondeo. En la base local inspeccionada,
FactICO es una vista y los índices de FactNovedadesSico no son únicos, por lo
que los índices no garantizan ese invariante. Examine también el plan y los
índices de las tablas subyacentes a la vista; no cree índices a ciegas.
En Android, Expo Go no registra notificaciones push en este cliente; para
probar avisos con la app en segundo plano se requiere un development build o
una compilación instalada, además del worker y el token del dispositivo
registrados correctamente.

#### Despliegue y diagnóstico

1. Verifique copia de seguridad y pare el worker antiguo antes de aplicar la
   migración 010; cambia el índice de deduplicación y el worker anterior no es
   compatible con ese índice. Aplique las migraciones en orden con el DBA,
   despliegue la nueva API y el nuevo worker y reinícielos coordinadamente.
   No se limpian tokens, histórico ni outbox. Mantenga la misma clave Fernet.
2. En el Compose de la raíz, las variables en `environment` se interpolan desde
   el entorno/archivo de interpolación, no desde `env_file`; valores vacíos
   pueden sobrescribir `backend/.env`. Use por ejemplo
   `docker compose --env-file backend/.env up -d --build api push-worker` desde
   la raíz. Compruebe `docker compose ps` y los logs de ambos procesos sin
   compartir credenciales ni la salida completa de configuración.
3. En EAS confirme las credenciales FCM HTTP v1 del mismo proyecto y paquete
   Android usados en el build instalado. Confirme además permisos del sistema,
   canales habilitados, conexión y que la app registre el token tras iniciar
   sesión. La app muestra un aviso y permite reintentar si el registro falla;
   vuelve a intentarlo al regresar a primer plano.
   Para iPhone se necesita una cuenta Apple Developer, un identificador de
   aplicación iOS registrado y la clave APNs configurada en EAS. El `app.json`
   de este proyecto todavía no define `ios.bundleIdentifier`: confirme el
   identificador existente antes de configurarlo, sin asumir que coincida con
   Android. Compruebe en el build firmado el entitlement `aps-environment`
   correspondiente al perfil de distribución y solicite permiso de avisos.
   Configure una URL HTTPS accesible desde el dispositivo al compilar.
4. Consulte la **misma base de datos configurada en producción**, en modo de
   lectura, sin extraer tokens ni códigos de acceso:

   ```sql
   SELECT plataforma, activo, count(*) FROM "DW_CONFIG".expo_push_tokens
   GROUP BY plataforma, activo;
   SELECT estado, ultimo_error, count(*) FROM "DW_CONFIG".expo_push_outbox
   GROUP BY estado, ultimo_error ORDER BY estado, ultimo_error;
   SELECT inicializado, categorias_inicializadas, ultimo_sondeo
   FROM "DW_CONFIG".expo_push_poll_state WHERE id = 1;
   ```

   Sin tokens activos no habrá destinatarios. `recibo_pendiente` espera la
   confirmación de Expo; los errores de credenciales deben corregirse en Expo,
   no limpiando tablas. `DeviceNotRegistered` desactiva el token y requiere
   volver a registrar el dispositivo. No borre el histórico ni reinicie el
   snapshot: podría suprimir avisos nuevos o provocar una avalancha. Analice
   cualquier reproceso individual con el DBA después de identificar el error.

#### Validación en Android

- Instale un build compatible, permita notificaciones y badges en el sistema
  y en el launcher, inicie sesión y compruebe el registro activo y el sondeo.
- Para ICO, ISV, Inasistencia y Daño operativo, cree o asigne un registro al
  operador, confirme un evento y una entrega, ticket aceptado y receipt. Repita
  los sondeos y compruebe que no aparece otra entrega del mismo evento/token.
- Repita con la app abierta, minimizada y cerrada por el usuario. Revise permisos,
  canal, restricciones de batería, conectividad y logs si el receipt es correcto
  pero no aparece el aviso; la aceptación de Expo no garantiza la visualización.
- Con varias novedades sin abrir, compruebe el contador; abra una por una y
  confirme que disminuye y se sincroniza también en otro dispositivo tras
  actualizar. Verifique una reasignación entre operadores y los IDs iguales
  entre fuentes. El total inicial considera no vistas las novedades sin
  registro previo de lectura.
- Pruebe al menos un launcher Samsung/Xiaomi y el launcher objetivo. Android no
  garantiza badges numéricos: algunos launchers solo muestran un punto o no
  los admiten. La versión actual de Expo puede cancelar todas las notificaciones
  al poner el badge a cero en Android; la app evita hacerlo si hay avisos de
  otro tipo, por lo que el contador podría quedar desactualizado hasta que
  desaparezcan esos avisos. Los permisos/canales pueden bloquearse por usuario.
- En Android y en un iPhone con build firmado, registre ambos dispositivos del
  operador, cree y asigne una tarea y verifique una entrega por dispositivo.
  Complete la tarea y compruebe el aviso al creador; después ciérrela y
  compruebe el aviso al operador. Repita con la app abierta, minimizada y
  cerrada y revise los tickets y receipts para cada evento. Al tocar el aviso,
  verifique Tareas para asignación/cierre y Tareas creadas para completada.
  Pruebe también el caso sin token activo y revise la advertencia de cierre.

`GET /health` verifica que la API responde; `GET /health/database` verifica
que la conexión configurada puede ejecutar `SELECT 1`. Este último devuelve
`200` cuando la conexión funciona y `503` si no está configurada o no se puede
conectar. `GET /docs` publica OpenAPI.

## Pruebas

```powershell
.\venv\Scripts\python.exe -m unittest discover -s tests
```
