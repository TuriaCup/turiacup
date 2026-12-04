# CLAUDE.md — Turia Cup

Guía para trabajar en este repo. El dueño del código **no es técnico**: explica los cambios en
lenguaje llano y no des por hecho que puede tocar consolas, DNS o SQL por su cuenta.

El `README.md` ya documenta el alta de la D1, el alta del proyecto en Cloudflare, el dominio,
Resend y el uso del panel de admin. **No dupliques nada de eso aquí**: remite al README.

## Qué es

Web pública del torneo de fútbol base **Turia Cup**: landing + formulario de inscripción +
módulo de torneo (clasificaciones, equipos, jugadores) + panel de administración.

Es un **Cloudflare Worker con assets estáticos** (modelo unificado: un solo Worker sirve
`public/` y la API). Repo `TuriaCup/turiacup`, Worker `turiacup`, dominio `turiacup.com`.
Base de datos: **Cloudflare D1** (`turiacup-db`, binding `DB`). Email: Resend.

## Estructura

- `worker/index.js` — router manual (`matchPath`) y `export default { fetch }`. Todo lo que
  no case devuelve 404. Hay un `try/catch` global que convierte cualquier excepción en un
  500 genérico **sin log**: si algo falla en silencio, reprodúcelo con `wrangler dev`.
- `worker/routes/inscripcion.js` — `POST /api/inscripcion` (valida, guarda en D1, avisa por email).
- `worker/routes/plantilla.js` — `/api/plantilla/:slug` (GET/PUT): la plantilla que rellena cada club
  desde su enlace privado. Sin auth: el secreto es el código del slug. El PUT respeta el ajuste
  `subidas_abiertas` y sustituye jugadores + `staff` del equipo de una tacada.
- `worker/routes/public.js` — `/api/equipos`, `/api/equipos/:id`, `/api/jugadores/:id`,
  `/api/clasificacion`, `/api/partidos`. Sin auth, pero todas pasan por `estadoPublicacion`
  (`worker/lib/ajustes.js`) y devuelven `{ publicado, visible }`: si el torneo no está publicado y
  quien pide no es el admin, responden 200 con `visible: false` y los datos vacíos.
- `worker/routes/admin.js` — CRUD de equipos, jugadores/plantillas y partidos/resultados, más
  `POST /api/admin/equipos/importar` (alta masiva de equipos desde texto pegado; con
  `previsualizar: true` no escribe nada) y `GET/PUT /api/admin/ajustes` (interruptor de publicación).
- `worker/routes/entradas.js` — venta de entradas con Stripe: `/api/entradas/tipos`, `/api/entradas/comprar`
  (crea el pedido y la sesión de Stripe Checkout), `/api/entradas/pedido/:codigo`, `POST /api/stripe/webhook` y
  `/api/admin/entradas/*` (tipos, pedidos, invitaciones, rifa, informe, ajustes de la puerta).
- `worker/routes/puerta.js` — `/api/puerta/*`: escáner de la puerta (validar, deshacer, buscar, venta en puerta,
  contador de salidas, lista sin conexión y sincronización).
  Lógica compartida en `worker/lib/entradas.js` y llamadas a Stripe sin SDK en `worker/lib/stripe.js`.
- `worker/lib/` — `http.js` (respuestas JSON, `clean`, `escapeHtml`, `parseId`),
  `auth.js` (cookie de sesión firmada con HMAC-SHA256), `xlsx.js` (parseo del Excel de plantillas),
  `ajustes.js` (interruptores `torneo_publico` y `subidas_abiertas`, y `estadoPublicacion`),
  `entregas.js` (slug + código aleatorio de los enlaces por club, y lectura de la plantilla).
- `public/` — sitio estático servido tal cual: `index.html` (landing), `torneo.html`,
  `equipo.html`, `jugador.html`, `admin.html`, más `css/`, `js/`, `img/` y
  `plantillas/plantilla-modelo.xlsx`.
- `public/app.html` + `js/app.js` + `css/app.css` — la **app del torneo** (`/app`): una sola página con cinco
  pestañas abajo (Inicio, Partidos, Grupos, En directo, Más; Equipos se abre desde Más) y fichas de equipo/partido/jugador encima. Usa las
  mismas APIs públicas que el resto. `manifest.webmanifest` + `img/app/` la hacen instalable («Añadir a pantalla
  de inicio»). No hay service worker a propósito: así nunca enseña resultados viejos.

## Ejecutar y desplegar

```bash
npm install
npm run dev      # wrangler dev  → http://localhost:8787
npm run deploy   # wrangler deploy
```

El proyecto de Cloudflare está conectado a Git, así que un `git push` también puede desplegar.
Los secretos (`ADMIN_PASSWORD`, `SESSION_SECRET`, `RESEND_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PUERTA_PASSWORD`,
`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`, `TWILIO_PLANTILLA_SID`) van como secretos del
Worker, nunca en `wrangler.toml`; en local van en `.dev.vars` (ignorado por git). En
`wrangler.toml` solo hay variables no sensibles (`NOTIFY_EMAIL`, `FROM_EMAIL`).

## Base de datos

- `schema.sql` — tabla **`inscripciones`**: una fila por formulario enviado (`club`,
  `categorias` como texto separado por comas, `ciudad`, contacto, `comentarios`).
  No la lee ninguna pantalla: se consulta por CLI (ver README).
- `schema_torneo.sql` — módulo de torneo:
  - **`teams`**: equipo (nombre, `category` U9-U12, `group_name`, ciudad, logo).
  - **`players`**: plantilla de un equipo (`dorsal`, `nombre`, `apellidos`,
    `fecha_nacimiento`, `dni`). Borrado en cascada al borrar el equipo.
  - **`matches`**: partido (`category`, `phase` = `grupos`/`oro`/`plata`/`bronce`,
    `group_name` o `round_name`, equipos, marcador, `played`, `scheduled_at`, `venue`).
  - **`goals`**: goles de un jugador en un partido (`count` = cuántos).
- `schema_ajustes.sql` — tabla **`settings`** (`key`/`value`): `torneo_publico` (`'0'` = modo interno,
  `'1'` = publicado) y `subidas_abiertas` (`'0'` = plazo cerrado para los clubes). Además, la clave `aviso`
  guarda el banner de la app como JSON (`{ texto, tipo: 'info'|'urgente', publicado_at }`); sin fila = sin aviso.
- `schema_compartidos.sql` — **`compartidos`** (`codigo`, `titulo`, `html`): páginas que solo se ven con el
  enlace `/c/<codigo>` (propuestas de calendario para el comité). Las sirve `worker/routes/compartidos.js`.
- `schema_entradas.sql` — `entradas_tipos`, `entradas_pedidos` (`codigo` = secreto del enlace `/entradas/<codigo>`;
  `estado` pendiente/pagado/caducado/reembolsado; `metodo` stripe/efectivo/tarjeta/invitacion), `entradas_lineas`,
  `entradas` (una por persona: `numero` de 9 cifras, `rifa`, estado en la puerta), `entradas_accesos` (cada escaneo:
  entrada/salida, instalación, quién), `entradas_salidas_anonimas` (el +1), `entradas_aforo` (contadores de gente
  dentro por día e instalación) y `rifa_sorteos`. Las crea también `ensureEntradasTables`. Ajustes en `settings`:
  `venta_entradas`, `puerta_minutos` e `instalaciones` (JSON con hora de cierre).
- `schema_entregas.sql` — **`upload_links`** (una fila por equipo: `slug` único con el código aleatorio,
  `last_upload_at`, `last_upload_count`) y **`staff`** (cuerpo técnico del equipo: `nombre`, `apellidos`,
  `cargo`, `dni`). Las crea también `ensureEntregasTables` al generar los enlaces.

Los dos ficheros son idempotentes (`CREATE TABLE IF NOT EXISTS`) y se aplican a mano con
`wrangler d1 execute`. No hay sistema de migraciones: un cambio de esquema es SQL manual.

## Convenciones

- **Todo de cara al usuario en español**: textos, mensajes de error de la API, endpoints
  (`/api/equipos`, `/api/jugadores`, `/api/clasificacion`).
- **Nombres mezclados a propósito**: las tablas del torneo y sus claves están en inglés
  (`teams`, `players`, `matches`, `goals`, `home_team_id`), pero las columnas de datos
  personales y la tabla `inscripciones` están en español (`nombre`, `apellidos`,
  `fecha_nacimiento`, `dni`). Respeta lo que ya hay en cada tabla.
- **Commits en español, una línea, empezando por infinitivo** ("Añadir…", "Ajustar…",
  "Permitir…"). Sin prefijos tipo `feat:`.
- Sin framework ni build: JS a mano, HTML por plantillas de string, CSS con variables.

## Trampas no obvias

- **Los ficheros de `public/` nunca llegan al Worker**: Cloudflare sirve el asset antes de
  ejecutar el código. El `fetch` del Worker solo ve rutas que no existen como fichero.
  Por eso el binding `ASSETS` está declarado pero no se usa en el código.
- **`admin.html` es un fichero público**: cualquiera puede abrirlo. La protección real está
  en `requireAdmin` sobre `/api/admin/*`, no en la página. No metas datos sensibles en el HTML.
- **Las variables CSS mienten**: `--blue-900/700/500` contienen naranjas (`#ff7900`). Es
  herencia de la paleta anterior; cambiar el nombre obliga a tocar los tres CSS.
- **`public/js/*.js` son scripts clásicos, no módulos**: las funciones de `utils.js`
  (`escapeHtml`, `fetchJson`, `formatFecha…`) son globales y `utils.js` debe ir **antes** del
  script de la página en el HTML. En `worker/` sí se usan `import`/`export` de ESM.
- **Subir una plantilla Excel reemplaza la plantilla entera**: `handleUploadPlantilla` borra los
  `goals` de los jugadores del equipo, luego `DELETE FROM players WHERE team_id = ?` y reinserta,
  así que los `players.id` cambian. Resubir el Excel de un equipo con partidos ya jugados le borra
  los goleadores: hay que volver a guardar esos resultados.
- **Guardar un resultado reescribe los goleadores**: `handleResultadoPartido` borra todos los
  `goals` del partido y vuelve a insertar los que lleguen. Mandar el marcador sin la lista
  `goals` deja el partido sin goleadores.
- **Partidos de fase final sin equipo**: `home_team_id`/`away_team_id` pueden ser NULL fuera de la fase de
  grupos; entonces `home_label`/`away_label` dicen quién ocupará el hueco («Mejor primero», «Ganador Octavo 1»).
  Las columnas las crea `ensureDirecto` (ALTER TABLE) y las consultas de partidos usan LEFT JOIN +
  `COALESCE(nombre, label, 'Por definir')`. Resultado y directo se bloquean hasta asignar los dos equipos.
- **Eliminatorias encadenadas** (`worker/lib/eliminatorias.js`): al guardar un resultado de fase final (a mano o al
  finalizar el directo) el ganador se copia al hueco `winner_slot` del partido `winner_to` (y en el triangular el
  perdedor a `loser_to`), solo si ese partido no se ha jugado. Empate en un partido que lleva a otro → penaltis
  obligatorios (`home_pen`/`away_pen`). «Reiniciar» vacía el hueco que había llenado. Los enlaces se cargaron por SQL.
- **La clasificación no se almacena**: se calcula al vuelo con los partidos de `phase='grupos'`
  y `played=1`. Desempate: puntos → diferencia de goles → goles a favor → nombre.
- **La ruta `/api/admin/equipos/importar` va antes que `/api/admin/equipos/:id`** en `routeAdmin`.
  Si se invierte el orden, `importar` cae en el comodín `:id` y responde «Id inválido».
- **La subida de plantillas en lote es solo frontend**: `public/js/admin.js` adivina el equipo por el
  nombre del fichero (`proponerEquipo`) y va llamando al endpoint de siempre, uno a uno. No hay
  endpoint de lote en el Worker.
- **`CATEGORIAS_VALIDAS` (`U9`-`U12`) está duplicada en cuatro sitios**: los tres ficheros de
  `worker/routes/` y `public/js/admin.js`. Añadir o quitar una categoría exige tocarlos todos.
- **Ni el DNI ni la fecha de nacimiento salen por la API pública**: `public.js` no selecciona `dni`, y de
  la fecha solo devuelve `substr(fecha_nacimiento, 1, 4) AS anio_nacimiento`. El dato completo solo está en
  `/api/admin/equipos/:id/jugadores` y en `/api/plantilla/:slug` (el enlace del propio club). Mantenlo así:
  son datos de menores.
- **`players.intolerancias` se crea sola**: `ensureIntolerancias` (`worker/lib/entregas.js`) hace el `ALTER TABLE` la primera vez que se toca la plantilla; los jugadores antiguos quedan con la casilla en blanco (NULL). Es opcional y no bloquea el guardado.
- **`wrangler d1 execute` sin `--remote` va a la base local** de `.wrangler/`, no a producción.
- **En `/api/plantilla/:slug` la fecha de nacimiento es obligatoria y el DNI no**: la pantalla marca los dos
  con asterisco (a propósito: si se dice que el DNI es opcional, no lo rellenan), pero solo la fecha bloquea
  el guardado. El DNI que falta se avisa con un `confirm` en el navegador. El Excel del panel sigue siendo
  más flexible: ahí solo nombre y apellidos son obligatorios.
- **`subidas_abiertas` falla en ABIERTO**, al revés que `torneo_publico`: si falta la clave o peta la
  consulta, los clubes pueden seguir entregando. El enlace ya es el secreto; el plazo es comodidad, no
  seguridad. `torneo_publico`, en cambio, falla en cerrado.
- **Lo que solo se ve con enlace NO va en `public/`**: el repo de GitHub es público, así que un fichero ahí
  (aunque tenga nombre secreto) lo ve cualquiera. Va en la tabla `compartidos` y se sirve en `/c/<codigo>`
  con `noindex`. Para cambiar una página, `UPDATE compartidos SET html = … WHERE codigo = …` (mismo enlace).
- **`/plantilla/:slug` no es un fichero**: lo sirve el Worker con `env.ASSETS.fetch` (el binding que antes
  estaba declarado sin usar) devolviendo `subir-plantilla.html`, y si eso fallara, redirige a
  `/subir-plantilla.html?c=<slug>`. El JS de la página lee el slug de las dos formas. Ojo con la ruta
  estática `/plantillas/` (en plural): es la carpeta del Excel modelo, no tiene nada que ver.
- **El modo interno falla en cerrado**: si la tabla `settings` no existe o la consulta peta,
  `isTorneoPublico` devuelve `false`, es decir, el torneo queda oculto (nunca se filtra por error).
  `setTorneoPublico` hace `CREATE TABLE IF NOT EXISTS` antes de escribir, así que el panel funciona
  aunque nadie haya aplicado `schema_ajustes.sql`.
- **El admin ve el torneo aunque no esté publicado**: `estadoPublicacion` deja pasar las peticiones con
  cookie de sesión válida. Si tocas las rutas públicas, mantén ese comportamiento o el panel (que usa
  `/api/equipos` y `/api/partidos`) se queda sin datos.
- **Entradas: el pedido se confirma por dos caminos** (webhook de Stripe y la página `/entradas/<codigo>`, que
  consulta la sesión a Stripe). `confirmarPedido` es idempotente gracias al `UPDATE … WHERE estado = 'pendiente'`:
  solo quien cambia el estado crea las entradas y manda el email. No lo rompas.
- **`venta_entradas` falla en CERRADO** (como `torneo_publico`): sin ajuste o sin `STRIPE_SECRET_KEY` no se vende por
  la web. La venta en puerta y las invitaciones no dependen de ese interruptor.
- **`/entradas/:codigo` lo sirve el Worker** (`servirPaginaConCodigo` → `mis-entradas.html`), igual que
  `/plantilla/:slug`. No confundir con el fichero `entradas.html` (la página de compra).
- **Las entradas salen por dos canales**: `enviarEntradas` (`worker/lib/entradas.js`) manda email (Resend) y WhatsApp
  (Twilio, `worker/lib/whatsapp.js`) a la vez. Úsala siempre que se creen o reenvíen entradas. El WhatsApp usa una
  plantilla aprobada por Meta con cuatro variables (nombre, «N entradas», enlace, `<codigo>.pdf` del documento): si cambias el orden o el número de
  variables, hay que aprobar otra plantilla. Los móviles se guardan normalizados (`normalizarTelefono`, +34 por defecto).
- **PDF de las entradas** (`worker/lib/pdf.js`): escrito a mano, sin librerías (Helvetica estándar, texto en WinAnsi, QR
  como rectángulos con el `qrcode.js` de `public/js/vendor/`). Rutas: `/entradas/<codigo>.pdf` (todas, va en el
  WhatsApp como `{{4}}`) y `/e/<token>.pdf` (una). El email adjunta un PDF por entrada.
- **Enlace de una sola entrada**: `/e/<numero>-<firma>`, firma = HMAC de `SESSION_SECRET` (`tokenEntrada` /
  `leerTokenEntrada` en `lib/entradas.js`). Cambiar `SESSION_SECRET` invalida estos enlaces (y los de los emails ya
  enviados); el enlace del pedido (`/entradas/<codigo>`) no depende de él.
- **`STRIPE_API_BASE`, `RESEND_API_BASE` y `TWILIO_API_BASE`** solo sirven para probar en local contra servicios simulados.
  **`PAGO_SIMULADO = "1"`** es para una copia de pruebas con su propia D1: nunca en producción.
- **La puerta tiene su propia sesión** (`PUERTA_PASSWORD` + nombre, cookie `puerta_session`, `sesionPuerta` en
  `auth.js`) que solo abre `/api/puerta/*`. La sesión de admin también vale allí. Las rutas de puerta van en
  `worker/routes/puerta.js` envueltas en `conPuerta`.
- **Número de entrada**: 9 cifras, la última de control Luhn (`normalizarNumero`, duplicado en `control-acceso.js`).
  El QR lleva `TC-<numero>`. Rifa: `MAX(rifa)+1` dentro del mismo lote de `crearEntradas`.
- **La gente dentro NO se calcula leyendo todos los escaneos** (plan gratuito de D1): cada escaneo en vivo actualiza
  `entradas_aforo` y el estado de la entrada (`registrarAcceso`). `recalcularDia` rehace el día entero y solo se usa
  al subir escaneos sin conexión o al deshacer. Si añades otra forma de crear accesos, pasa por una de las dos.
- **La lista sin conexión se baja por partes**: `?desde=` devuelve solo las entradas con `actualizada_at` posterior.
  Cualquier cambio en una entrada que afecte a la puerta (anularla, una entrada nueva) debe tocar `actualizada_at`.
- **`public/js/vendor/`** son librerías copiadas tal cual (`qrcode.js` MIT para pintar QR, `jsQR.js` Apache-2.0
  para leerlos con la cámara). No las edites.
- **La app navega por el hash** (`#partidos`, `#equipo/12`, `#partido/34`, `#final/plata`) y reutiliza las tablas
  y el cuadro de `utils.js`, que enlazan a `equipo.html?id=…`: `app.js` intercepta esos clics y los convierte en
  fichas. Si cambias el formato de esos enlaces en `utils.js`, revisa el `match` del listener de `app.js`.
- **«Mi equipo» no tiene cuentas**: se guarda en `localStorage` (`tc-fav`, `tc-cat`) del móvil. Descartado a
  propósito el inicio de sesión. `/app?categoria=U10` abre esa categoría.
- **`clasificacionPorPosicionesHtml` y `fasePorPosicion` viven en `utils.js`** (las usan `torneo.html` y la app).
  La regla de qué puesto va a Oro/Plata/Bronce está ahí, en un solo sitio.
- **Aviso de la organización** (panel → Avisos): `PUT /api/admin/aviso` lo publica (texto vacío lo quita) y
  `GET /api/aviso` lo sirve a la app, que lo consulta cada 30 s. Respeta el modo interno como las demás rutas
  públicas. Quien lo cierra en el móvil no lo vuelve a ver hasta que se publica otro (se compara `publicado_at`),
  así que corregir una errata también lo vuelve a enseñar a todos.
- **Móvil = app, ordenador = páginas de siempre**: `public/js/redireccion.js` (en el `<head>` de `torneo`, `equipo`,
  `partido`, `jugador`, `cuadro` y `app`, justo DESPUÉS del meta viewport) manda los móviles (≤ 800 px o pantalla
  con lado corto ≤ 600 px) a la ficha equivalente de `/app#…` y los ordenadores de `/app` a la página clásica. La app
  instalada nunca se redirige. El menú hace lo mismo con CSS: `.nav-solo-ordenador` («Clasificación y equipos») y
  `.nav-solo-movil` («App del torneo»). Si añades una página del torneo, añade también su equivalencia ahí.
- **«Atrás» en la app**: cada paso se numera en `history.state.paso`. Con el paso 0, la flecha vuelve a la página de la
  web de la que se vino (o a `/`). Si reescribes la URL con `history.replaceState`, pasa `history.state` para no
  perder la numeración.
- **Todo lo que se nombra se puede pulsar**: en la app, grupo, categoría, fase, campo, jugador y equipo son enlaces.
  Las rutas admiten la categoría al final (`#grupos/C/U11`, `#final/oro/U10`, `#inicio//U12`) y, si es otra, la app
  cambia de categoría sola; `#sedes/<campo>` abre el mapa con ese campo marcado. Tras aplicar el grupo o el campo
  del hash, se quita del hash (`replaceState`) para que el refresco automático no deshaga lo que elija el usuario.
- **Plan gratuito de Cloudflare (100.000 peticiones al Worker y 5 M de filas leídas de D1 al día)**. Se esperan
  1.500-2.000 visitas, así que:
  - la app pide todo en UNA petición, `GET /api/app?categoria=` (equipos + partidos + clasificación + aviso), y la
    pestaña En directo usa `GET /api/directo` (partidos sin terminar de todas las categorías);
  - refresca cada 30 s solo con partidos en juego y cada 2 min si no; además, al cambiar de pantalla vuelve a pedir
    los datos si tienen más de 20 s (`FRESCO_MS`), al volver a la app (visibilitychange/pageshow/focus) y al pulsar
    la pestaña en la que ya se está. Las peticiones de la app van con `cache: 'no-store'` (`pedir` en `app.js`);
  - `conCache` (`worker/index.js`) guarda 15 s en la caché del borde las respuestas públicas publicadas, así que
    D1 se lee unas pocas veces por minuto aunque haya cientos de móviles. El admin (cookie válida) se la salta.
    Consecuencia: tras cambiar algo, el público puede tardar hasta 15 s en verlo (y hasta 15 s en dejar de ver el
    torneo al volver a modo interno). Los ficheros de `public/` no cuentan como peticiones.
- **En directo** junta los partidos en juego de las cuatro categorías. En la fase
  final, la etiqueta del partido incluye la copa («Copa Oro · Semifinal · 2»), también en `matchCardHtml` de `utils.js`.
- **Cómo llegar**: las instalaciones están en `SEDES_TORNEO` (`public/js/miniplano.js`): nombre, `destino` (lo que se
  busca en Google Maps para la ruta), texto de la entrada y mapa 3D (`imagen` = versión ligera de 1600 px para el
  móvil, `imagenGrande` = original, que se abre con «Ampliar»). Los originales vienen de la rama `mapas-instalaciones`
  (que es una versión antigua de la web: no se debe fusionar, solo se copiaron las imágenes). Se muestran siempre todas, primero las de la
  categoría elegida. Un campo se asigna a su instalación por palabra clave (`detectar`: «camarena»/«resort», «cracks»,
  «beniferri»).
