# Inicio único de Central Comercial

## Paquete completo y datos en tu PC

Esta versión incluye la interfaz compilada y el servidor de Central Comercial. Durante la preparación instala las dependencias de la app desde npm. En el primer inicio obtiene una copia íntegra de los registros publicados mediante la conexión privada existente y pausa la instancia publicada. No traslada mientras existan envíos con una asignación todavía vigente. El traslado es repetible ante fallos de red, y una base local existente nunca se sobrescribe con la copia de la publicación.

Después del traslado, Central Comercial trabaja en `http://127.0.0.1:39300`, dentro de la misma computadora, con sus datos en `%LOCALAPPDATA%\CentralComercial\runtime\records`. Esa carpeta se conserva al reiniciar y al actualizar el código. La publicación previa deja de ejecutar campañas y de servir los registros administrativos; muestra cómo abrir la instancia local. No hay dos motores activos ni dos interfaces que debas operar. Las cuatro apps que se promocionan siguen usando sus sitios públicos habituales.

El servidor escucha solo en loopback y rechaza nombres de host u orígenes de otros sitios en su API local. No habilita acceso desde Internet o desde otros equipos de la red. La copia de traslado no incluye credenciales de correo ni perfiles de WhatsApp; se reutilizan los ya guardados. Si el traslado no se verifica, el inicio se detiene sin crear una base vacía ni enviar mensajes.

## Circuito autónomo

En **Iniciar Central Comercial**, configurar aplicación, país, límite total, objetivo mensual y canales. Con la opción OpenJarvis activa, el sistema solicita una estrategia al motor local, valida que sus consultas correspondan al país y a la actividad de esa app y aplica esas consultas a la investigación. Hasta contar con una estrategia válida no investiga ni prepara promociones para esa campaña. Las búsquedas consultan fuentes públicas, verifican actividad y país, deduplican contactos y conservan las páginas pendientes. Los errores o bloqueos de fuentes se muestran y no se reemplazan con contactos inventados.

Las notas usan el catálogo y las condiciones verificadas, no precios generados por el modelo. Los envíos operan las 24 horas respetando pausa, límites de WhatsApp, exclusiones y autorización de cada canal. Una búsqueda de teléfonos no da autorización para escribirles por WhatsApp salvo WhatsApp institucional publicado y verificado o consentimiento registrado. Si se eligen ambos canales, se prepara una sola conversación por contacto y campaña, usando el canal preferido cuando está habilitado.

WhatsApp utiliza la sesión ya vinculada y requiere aceptación del servidor para registrar un envío aceptado. Solo procesa chats comerciales previamente asociados a mensajes de Central, no grupos ni otros chats del teléfono. Las consultas de catálogo reciben respuestas verificadas; una solicitud de baja revoca el contacto. Negociaciones, condiciones no confirmadas y avisos de pago crean una tarea para el propietario. La API web es extraoficial: cambios del servicio, revocaciones o un QR nuevo pueden necesitar intervención. No se garantiza disponibilidad permanente del proveedor.

Cuando hay intención de contratar, se crea la ficha del cliente y una tarea para confirmar plan y condiciones. La cuenta corriente registra vencimientos según la suscripción acordada. Los pagos nuevos permanecen pendientes y solo se cuentan como clientes con primer pago después de la revisión manual del propietario.

Abrir `INICIAR_CENTRAL_COMERCIAL.bat` en la raíz del proyecto actualizado. Requiere Node.js 22 o posterior. No requiere instalar dependencias nuevas para el supervisor.

## Uso diario

1. La primera vez, cerrar las ventanas anteriores de correo, WhatsApp y puente OpenJarvis. No cerrar ni desvincular el WhatsApp del teléfono.
2. Abrir el iniciador único. Reutiliza `.env` del correo y la sesión privada de WhatsApp en sus carpetas existentes; no los copia, borra ni pide otras claves.
3. Mantener abierta esa única ventana. La página de Central Comercial se abre en Windows y muestra el estado de cada componente en **Conexiones → Tu computadora**.
4. Para detener el conjunto, usar Ctrl+C en la ventana. El supervisor solo termina los procesos que él inició. La detención manual no se revierte automáticamente durante esa sesión.
5. Para el inicio tras reiniciar Windows, abrir una vez `ACTIVAR_INICIO_AUTOMATICO.bat` en la PC dedicada. Copia únicamente el código del paquete a una ubicación estable del usuario y agrega un iniciador en su carpeta Inicio. No requiere guardar la contraseña de Windows. Requiere que el usuario inicie sesión; no funciona antes de ese momento ni en una PC apagada. `DESACTIVAR_INICIO_AUTOMATICO.bat` retira ese iniciador sin borrar datos.

El inicio por sí mismo no crea campañas, cambia objetivos ni confirma pagos. Los ejecutores pueden procesar trabajos de campañas ya autorizadas y sus colas pendientes, respetando sus reglas. WhatsApp incluye promoción autorizada y consultas relacionadas, además de las comprobaciones al propietario.

## Qué localiza

- Conexión: variable `CENTRAL_CONFIG_FILE`, `.env` en la raíz o ruta guardada por el iniciador de WhatsApp en `%LOCALAPPDATA%\CentralComercial\WhatsApp\correo-path.txt`.
- Correo: `worker.mjs` y dependencias en la carpeta del `.env` ya configurado.
- WhatsApp: instalación y sesión existentes en `%LOCALAPPDATA%\CentralComercial\WhatsApp`, con su `browser-path.txt` guardado. No crea otra sesión.
- OpenJarvis: ejecutable `jarvis.exe` del PATH o `%LOCALAPPDATA%\OpenJarvis\src\.venv\Scripts\jarvis.exe`, ubicación usada por el instalador oficial de Windows. Se conserva compatibilidad con la variante sin la carpeta `src`. Se puede indicar `CENTRAL_JARVIS_EXE` para otra instalación de confianza.
- Ollama: API local `127.0.0.1:11434`. Central inicia Ollama si ya está instalado y comprueba que pueda cargar el modelo local. Si detecta una instalación incompleta de Windows, intenta repararla con WinGet conservando los modelos.

## Instalación inicial del motor

El paquete incluye `PREPARAR_CENTRAL_COMERCIAL.bat`. Revisa la conexión existente y ofrece preparar el motor mediante winget y uv después de escribir SI. No descarga ni ejecuta el instalador .ps1 ni el EXE de OpenJarvis. Ver la preparación integrada detallada al final de este documento.

OpenJarvis y Ollama deben estar instalados previamente con un modelo apropiado. Documentación oficial: https://open-jarvis.github.io/OpenJarvis/getting-started/installation/

No se instalan programas ni modelos en silencio. La app web no puede instalar software en tu computadora por el solo hecho de abrir un botón o un QR.

Se recomienda `qwen3.5:2b` para equipos con menos de 16 GB y `qwen3.5:4b` a partir de 16 GB; se reutiliza el modelo 2b si el 4b no está instalado. Esta selección es orientativa, no garantía de velocidad. Con menos de 6 GB no se arranca automáticamente la IA local. `OPENJARVIS_MODEL` permite elegir explícitamente otro modelo ya instalado; no se cambia por otro si se indicó esa variable.

Para comparar el 2B con una versión local de 4B, abrir `PROBAR_IA_LOCAL.bat` en la versión actualizada. Si falta `qwen3.5:4b-q4_K_M`, lo descarga de Ollama (unos 3,3 GB). Se comparan 12 casos comerciales simulados y se conserva el resultado en `runtime/model-evaluation.json`. El 4B se elige si mejora la puntuación, obtiene al menos 10 aciertos y evita todas las aprobaciones indebidas. Si el 4B elegido falla al cargar después, Central vuelve al 2B disponible para esa sesión. La comparación no solicita datos de clientes ni genera envíos. El iniciador conserva el funcionamiento habitual del correo y la sesión de WhatsApp.

El supervisor inicia OpenJarvis con motor Ollama y agente `simple`, en `127.0.0.1:8765`, con un perfil propio de Central Comercial. No conecta canales ni herramientas de shell al modelo. No hereda claves de proveedores cloud o contraseñas de correo. La configuración gestionada se guarda en `%LOCALAPPDATA%\CentralComercial\runtime\intelligence`; el perfil personal de OpenJarvis se conserva. El puente se conecta al modelo desde esta misma computadora; el usuario no necesita abrir una segunda interfaz de OpenJarvis.

## Límites claros

- El panel distingue un proceso iniciado de una conexión realmente confirmada. Los estados de correo, WhatsApp y OpenJarvis se toman de sus respectivos heartbeats.
- Falta de modelo, memoria o instalación se informa como pendiente; no se usa Gemini ni un servicio de pago como sustituto.
- El agente reporta solamente códigos de estado, modelo elegido y cantidad total de RAM. No transmite carpetas, QR, contraseñas ni salidas de procesos al servidor.
- No se habilitan túneles, puertos públicos, tareas administrativas, inicio de sesión automático ni acceso remoto al sistema.
- El guardián recupera una interrupción del supervisor y este recupera procesos con esperas progresivas de 5 segundos a 5 minutos. Los procesos nativos propios se coordinan mediante un envoltorio que los termina si pierde contacto con el supervisor. No se promete recuperación frente a toda posible terminación forzada del sistema; esto debe verificarse en Windows.
- Gmail crea una nueva conexión IMAP cuando pierde la anterior, conservando el último UID y las respuestas ya procesadas. Un rechazo de credenciales detiene los reintentos hasta que el propietario lo corrija.
- WhatsApp conserva su perfil y diario de envíos. Un corte temporal solicita reinicio del componente. Si la sesión fue revocada o la cuenta no coincide, requiere intervención; no se elimina la sesión ni se intenta eludir la vinculación por QR.
- Antes de SMTP se guarda y sincroniza a disco un identificador de intento. Los resultados quedan conservados incluso después de confirmar al servidor. Un mensaje ya intentado no vuelve a enviarse al recuperar el trabajo, aunque reaparezca con otra asignación. Los resultados inciertos requieren revisión.
- El inicio único actualiza únicamente los ejecutores conocidos de correo y WhatsApp con la versión incluida. Conserva una copia del código anterior. No reemplaza `.env`, claves, estado de correo, perfiles de WhatsApp ni carpetas completas.
- Si Windows bloquea un archivo, detener la instalación y revisar el motivo; no desactivar Control Inteligente de Aplicaciones, antivirus ni otras protecciones.

Las consultas y estrategias requieren la versión actualizada de Central Comercial publicada y el puente actualizado que incluye este proyecto. La instalación y el funcionamiento en el equipo Windows del propietario siguen pendientes de verificación presencial.

## Conservación de datos

El supervisor descarga una copia de la base comercial y las colas cada minuto por la conexión privada existente. Verifica integridad y la escribe de forma atómica en `%LOCALAPPDATA%\CentralComercial\runtime\backups\latest.json`, conservando hasta 12 puntos anteriores. No incluye el `.env`, las sesiones de WhatsApp ni los secretos de configuración. La app muestra la hora del último respaldo real. Son datos privados: no compartir esos archivos.

Si falla Internet o el servidor no tiene publicada esta versión, conserva el respaldo anterior y muestra el problema. No se restauran copias antiguas automáticamente sobre registros más nuevos. Una recuperación del servidor requiere revisar consistencia y envíos con resultado incierto antes de usar esas copias.

En el servidor, `CENTRAL_DATA_DIR` puede señalar una carpeta absoluta de un volumen persistente. Debe existir ese almacenamiento; una variable no garantiza durabilidad en un contenedor efímero. `DATABASE_URL` por sí sola no conecta PostgreSQL en esta versión. Si la base actual está corrupta, el arranque se detiene conservando el archivo y los respaldos en lugar de reemplazarla por datos iniciales.

### Preparación sin el instalador PowerShell

PREPARAR_CENTRAL_COMERCIAL usa el catálogo winget para Git, uv, Rust, Ollama y
las herramientas C++ de Microsoft. uv instala Python 3.12 y las dependencias del
motor oficial, fijado al commit afdbd5b35cb21f51564588c8cdbf6b74889c4f1f, en
%LOCALAPPDATA%/OpenJarvis/central-src. No ejecuta el instalador .ps1 ni el EXE de
OpenJarvis, no modifica políticas o protecciones, ni registra servicios.
La confirmación SI incluye descargas de varios GB y las autorizaciones normales
del instalador de Microsoft. Si winget falta, un permiso se rechaza, se requiere
reiniciar o un binario no inicia, se detiene con el motivo real; no declara éxito.
Comprueba importaciones del motor/extensión nativa y presencia del modelo.
Las claves y sesiones existentes no se copian a los instaladores.
Este método se revisó en el entorno de desarrollo; la ejecución e instalación
completas en Windows siguen pendientes de comprobar en la PC dedicada.

Detección v3: comprueba winget ejecutándolo, sin depender de existsSync para
alias de WindowsApps. Si falla el alias, consulta la ubicación del paquete de
Microsoft con Get-AppxPackage (solo lectura) y prueba su ejecutable. No registra
paquetes ni cambia las políticas de Windows.

### Director mensual como activación principal

Activar director autónomo toma el objetivo mensual, los países y cupos guardados.
Crea y mantiene campañas para las aplicaciones listas, excluye productos en
desarrollo y requiere estrategias validadas de OpenJarvis antes de investigar
o enviar. Continúa diariamente dentro de los límites, sin tope total de piloto.
Los envíos por WhatsApp requieren autorización ya registrada del destinatario;
la confirmación de pagos sigue siendo manual. No habilita países nuevos fuera
de los parámetros del objetivo. El piloto avanzado conserva su selección
manual y su tope total y desactiva el director mientras dure esa modalidad.
Activar la modalidad no equivale a haber enviado mensajes ni conseguido clientes.

### Contrato del planificador local

El servidor OpenJarvis se inicia sin agente genérico (server.agent vacío),
para que /v1/chat/completions use el motor directo y respete los mensajes,
temperatura y max_tokens del planificador. La versión fijada no transmite esos
parámetros al agente SimpleAgent. No se habilitan herramientas ni acciones del
modelo. La salida compacta debe superar las mismas validaciones de estructura,
país y actividad. Los fallos distinguen truncamiento, JSON, esquema, contenido
vacío y conexión; no convierten una respuesta inválida en una campaña enviada.

### Recuperación acotada de la planificación

La corrección del contrato permite como máximo tres intentos adicionales en
24 horas, uno por aplicación/país, únicamente si ya falló un intento anterior
al contrato nuevo y se agotó el cupo normal de seis. El historial se conserva
y reiniciar no renueva esta concesión. Los intentos nuevos se etiquetan con
la versión del contrato. No se cambia el límite diario de mensajes.
Las consultas de NeuroPlaneta reconocen centros institucionales de autismo,
TDAH, psicopedagogía y actividades terapéuticas; siguen excluyendo búsquedas
de personas/familias. Se conservan únicamente consultas que incluyen país y
actividad y, para NeuroPlaneta, una categoría institucional. Una estrategia
sin consultas válidas se marca fallida y no se reutiliza como completada.

### Ejecución con catálogo verificado

El director mensual aplica consultas determinísticas del público de cada app y
país autorizado cuando todavía no hay una estrategia válida del modelo. La UI
lo identifica como Catálogo verificado, sin presentarlo como resultado de IA.
Se comprueba que esas consultas sean exactamente las del catálogo antes de
investigar, preparar o enviar. Las propuestas válidas de OpenJarvis pueden
reemplazar esa base; sus fallos no bloquean una base del catálogo válida.
La interfaz muestra estado, páginas del cupo, motivo y próximo intento de
búsqueda. No elude bloqueos del buscador ni inventa contactos/resultados.

### Reparación de resultados de búsqueda ajenos

El plan de descubrimiento v3 archiva consultas, colas y contadores anteriores
por campaña, sin borrar registros ni reiniciar las solicitudes globales del día.
Las consultas deben buscar organizaciones compradoras y no la propia app.
Los títulos y resúmenes del listado se filtran por actividad y país antes de
abrir páginas; esos indicios no reemplazan la verificación en el sitio oficial.
Bing RSS se consulta con mercado e idioma; ante respuesta 200 sin resultados
pertinentes se permite una consulta HTML pública alternativa de DuckDuckGo.
No se cambia de método para evadir bloqueos ni se resuelven captchas.
No se siguen enlaces institucionales de páginas sin actividad comprobada,
salvo una visita a la portada para verificar un contacto que carece de contexto.
El cambio de cupo diario elimina esperas programadas si el propietario lo
aumenta y no hay un bloqueo del proveedor; no elimina solicitudes ya gastadas.

### Verificación de estado del director

Las campañas del director que estaban en lista pasan a activa cuando su base
comercial está lista; no se reactivan campañas pausadas ni productos en desarrollo.
Esto evita mostrar cero campañas activas mientras el director está ejecutándolas.
El estado de WhatsApp del objetivo consulta al ejecutor real y no usa el mensaje
fijo de conexión pendiente.
Se comprobó la regresión del respaldo en almacenamiento temporal: once solicitudes
consumidas, cola antigua, RSS ajeno, resultado HTML pertinente, portada, contacto,
borrador y aceptación de transporte simulada sin duplicados. También se revisó
el servidor HTTP de producción con copia aislada, actualización de objetivo,
activación/pausa y rechazo de orígenes externos. No son envíos reales.

### Calidad de correos públicos

La extracción toma correos de texto visible, enlaces mailto o datos de
organización, no de atributos de inputs ni de áreas de texto de formularios.
Una regla común excluye direcciones de ejemplo como tu@email.com. Esa misma
regla se aplica al preparar notas y al reclamar un envío, para bloquear también
borradores antiguos sin borrar sus registros. Las direcciones legítimas de
dominios gratuitos no se excluyen en bloque. El tipo de organización heredado
se conserva al editar aunque no pertenezca a las opciones predefinidas.

### Revisión de persistencia y recuperación — 14/11/2026

La revisión manual usa la misma validación de email que la extracción y el
transporte. Al iniciar, los correos de ejemplo de descubrimientos históricos
se descartan y sus notas de email sin intentos se rechazan; se conservan fuente,
notas, mensajes y evidencia previa. La corrección es idempotente. El resumen
excluye destinatarios no utilizables y notas de contactos descartados o dados
de baja. El programador no genera seguimientos nuevos para esos contactos.

Si falta la base principal pero quedan respaldos, un archivo temporal o el
registro de traslado, el servidor detiene el arranque para revisión. Un JSON
que no contiene las colecciones comerciales tampoco se convierte en una base
vacía. No se restauran copias antiguas automáticamente.

Validación: 76 pruebas de aplicación y 5 de transportes aprobadas, TypeScript,
compilación y comprobación HTTP del servidor de producción en copia aislada.
Una regresión ejecuta tres procesos sucesivos y comprueba descartes, bajas,
objetivo, cupos, pagos, confirmaciones y ausencia de reenvíos de resultado
incierto. Los transportes son simulados; no hubo promociones reales.

Esto no proporciona almacenamiento duradero a un alojamiento efímero ni
supervisión remota de la PC. Una publicación nueva debe conservar su carpeta
CENTRAL_DATA_DIR mediante el almacenamiento del alojamiento; la ruta por sí
sola no lo garantiza. La instalación local conserva la base fuera del código.
Quedan por comprobar en el equipo dedicado las conexiones reales, el inicio
con Windows y la continuidad al apagar o suspender el equipo.

La pantalla de persistencia describe el motor JSON que realmente se utiliza y
no ofrece una activación inexistente de PostgreSQL mediante DATABASE_URL.
Se retiró también esa configuración ficticia de .env.example. La copia JSON
que descarga la publicación cubre la base comercial; no reemplaza una copia de
las sesiones de los ejecutores ni constituye almacenamiento cloud automático.


### Lanzamiento 15/11/2026: una instancia autónoma y verificación sin envíos

Funeraria Control se incorpora por autorización del propietario, con búsquedas
públicas de funerarias y salas velatorias. No cambia países, horarios ni cupos
existentes. Sus precios y prueba siguen a consultar hasta registrar condiciones.

Primero abrir VERIFICAR_CENTRAL_COMERCIAL.bat: inicia el conjunto con
CENTRAL_DIAGNOSTIC_MODE=true. El programador no procesa tareas y los tres
endpoints de asignación de mensajes (email, WhatsApp y pruebas al propietario)
no entregan trabajos, aunque existan mensajes preparados. Las conexiones y la
lectura de respuestas comerciales pueden comprobarse; no se borran las colas.
Detener con Ctrl+C antes de abrir el iniciador normal para reanudar la operación
autónoma autorizada. El modo diagnóstico no cambia la pausa ni los límites
guardados. No activar inicio automático hasta concluir esta verificación.

La publicación y la vista previa de AI Studio pasan a supervisión: no ejecuta el programador
ni acepta cambios comerciales ni asignaciones de ejecutores, incluso si un
redespliegue pierde la marca antigua de traslado. Conserva los datos previos
para exportación/traslado. El primer traslado debe completarse ANTES de
reemplazar un contenedor efímero que contiene los únicos registros actuales.
No hay PostgreSQL ni una segunda base que deba sincronizarse. La base de
trabajo y sus copias quedan fuera del código, en la PC. Esta decisión depende
de conservar ese disco; las copias en el mismo equipo no cubren su pérdida.

El iniciador conserva la dirección HTTPS original y reporta cada 20 segundos
por la clave existente únicamente estados, conexiones confirmadas, modelo,
RAM y versión del código; no sube contactos, mensajes, claves ni sesiones.
La web admite esos reportes después del traslado. Vencen a los 90 segundos y
se pierden al reiniciar el servidor web, hasta recibir el siguiente. La caída
de la supervisión no detiene los ejecutores locales. No ofrece control remoto.
El archivo local runtime/estado.json contiene el mismo estado sin claves.

/api/status informa versión y huella SHA-256 de los archivos realmente en
uso. La huella permite contrastar publicación y paquete sin depender del
texto antiguo 1.0.0; una coincidencia de interfaz sola no prueba el backend.

El iniciador instalado consulta `main` en GitHub mientras está abierto.
Compila la actualización en una carpeta separada y guarda cuál quedó lista
para el siguiente arranque de Central Comercial. Al iniciar Windows con el
inicio automático habilitado, se aplica antes de arrancar el puente local
de OpenJarvis. El iniciador conserva el motor nativo, sus modelos, las
sesiones y los registros. Publish en AI Studio se gestiona por separado.
Las instalaciones con el iniciador anterior incorporan este mecanismo al
activar esta versión y abrirla una vez en Windows.


### Puesta en marcha conciliada — 15/11/2026

PONER_EN_MARCHA_CENTRAL.bat se usa después de cerrar el iniciador de
verificación con Ctrl+C. Comprueba que los tres puertos locales estén libres,
guarda la base local completa, solicita una copia congelada de la publicación
y verifica su integridad. Incorpora contactos, conversaciones y otros registros
faltantes por identificador. Conserva decisiones y configuración local,
archiva las diferencias y detiene conflictos de identidad, mensajes o pagos.
No importa las colas remotas a los ejecutores ni toca sus claves/sesiones.
Los intentos de envío pendientes de resultado quedan como desconocidos.

La conciliación conserva el mayor día de consumo de investigación y el contador
más alto de ese día. Para esta puesta en marcha, el propietario autorizó 24
páginas diarias, manteniendo los 10 correos diarios y los países existentes.
No reinicia solicitudes consumidas. La copia íntegra de cada lado y el informe
quedan en runtime/reconciliation; runtime/reconciliation-report.json resume
el resultado sin mensajes ni claves. El iniciador detecta cambios concurrentes
antes de reemplazar de forma atómica la base local.

Después de conciliar, configura el inicio con Windows mediante el mecanismo
existente (sin privilegios ni cambios de protección) y abre el guardián desde
la ubicación estable. Se activa el director mensual con las cuatro aplicaciones,
las reglas de WhatsApp y países guardados, con envíos habilitados las 24 horas. Desde ese momento puede
procesar campañas reales autorizadas; ya no es el modo de verificación.
