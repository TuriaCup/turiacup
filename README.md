# Turia Cup — web del torneo

Cloudflare Worker con assets estáticos + D1 para el formulario de inscripción y el módulo de torneo.

## Estado actual (2026-08-11)

**En producción y funcionando en `turiacup.com`:**
- Landing con logo, colores de marca (#FF7900) y fotos reales del torneo (hero + galería)
- Categorías U9-U12 con sus fechas (26-28 dic / 20-21 mar)
- Formulario de inscripción (selección múltiple de categorías) → guarda en D1 → email de aviso a `info@turiacup.com` vía Resend, todo verificado en vivo
- Los pasos 1-7 de abajo ya están hechos (quedan como referencia/histórico, no como pendientes)

**Módulo de torneo (nuevo):**
- Página `torneo.html` con clasificaciones por grupo, resultados, próximos partidos y la fase final (secciones Oro/Plata/Bronce, cruces pendientes de definir)
- Ficha de equipo (`equipo.html`) con plantilla, próximos partidos y partidos jugados
- Ficha de jugador (`jugador.html`) con goles totales y desglose por partido
- Panel de administración (`admin.html`, sin enlace público — acceso por URL directa) para gestionar equipos, plantillas (subida por Excel) y partidos/resultados/goleadores
- **Modo interno**: el torneo arranca oculto al público y se publica cuando tú quieras desde la pestaña «Publicación» del panel (ver más abajo)
- Ver "Configurar el módulo de torneo" más abajo para desplegarlo

**Pendiente:**
- Vídeos del torneo (sección "Vídeos" con placeholders — sin material aún)
- Cruces concretos de la fase final (el modelo ya soporta Oro/Plata/Bronce, falta definir el bracket)

## Estructura

- `public/index.html`, `public/css/`, `public/js/`, `public/img/` — landing pública (info, categorías, galería, vídeos, inscripción). Todo lo que hay en `public/` se sirve tal cual.
- `public/torneo.html`, `public/equipo.html`, `public/jugador.html` — páginas públicas del módulo de torneo
- `public/admin.html` — panel de administración (login + gestión de equipos/plantillas/partidos)
- `public/subir-plantilla.html` — página privada de cada club, servida en `/plantilla/<enlace>`, donde rellenan su plantilla
- `public/plantillas/plantilla-modelo.xlsx` — plantilla Excel modelo para que los equipos rellenen su roster
- `worker/index.js` — router del Worker; despacha a `worker/routes/` y `worker/lib/`
- `worker/routes/inscripcion.js`, `worker/routes/public.js`, `worker/routes/admin.js` — endpoints de la API
- `worker/lib/http.js`, `worker/lib/auth.js`, `worker/lib/xlsx.js` — utilidades compartidas, sesión de admin y parseo de Excel
- `schema.sql` — esquema de la tabla `inscripciones`
- `schema_torneo.sql` — esquema del módulo de torneo (`teams`, `players`, `matches`, `goals`)
- `schema_ajustes.sql` — esquema de la tabla `settings` (interruptores de publicación y de plazo)
- `schema_entregas.sql` — esquema de `upload_links` (enlace privado por equipo) y `staff` (cuerpo técnico)
- `wrangler.toml` — configuración del Worker, el directorio de assets y el binding a D1

## Requisitos previos

- Cuenta de Cloudflare (la misma donde está `turiacup.com`)
- Node.js instalado
- `npm install` en la raíz del proyecto (instala Wrangler y la librería `xlsx` para leer las plantillas Excel)

## 1. Crear la base de datos D1

```bash
wrangler login
wrangler d1 create turiacup-db
```

Copia el `database_id` que devuelve el comando y pégalo en `wrangler.toml`.

Aplica el esquema:

```bash
wrangler d1 execute turiacup-db --remote --file=./schema.sql
wrangler d1 execute turiacup-db --remote --file=./schema_torneo.sql
wrangler d1 execute turiacup-db --remote --file=./schema_ajustes.sql
wrangler d1 execute turiacup-db --remote --file=./schema_entregas.sql
```

(usa `--local` en vez de `--remote` para probar en tu máquina)

## 2. Probar en local

```bash
wrangler dev
```

Abre la URL que indique la terminal y prueba el formulario de inscripción.

## 3. Subir el código a GitHub

Ya está hecho: el repo vive en GitHub y cada `git push` puede disparar un nuevo deploy si el proyecto de Cloudflare está conectado a él.

## 4. Crear el proyecto en Cloudflare (Workers & Pages)

En el dashboard de Cloudflare:

1. **Workers & Pages → Create → Connect to Git**
2. Selecciona el repositorio del torneo
3. Cloudflare detecta `wrangler.toml` automáticamente (Worker + assets + binding D1 ya quedan definidos ahí, no hace falta configurarlos a mano en el dashboard)
4. Despliega

Si el binding a D1 no se aplica solo, revisa en **Settings → Bindings** que exista `DB → turiacup-db`.

## 5. Conectar el dominio turiacup.com

En el propio proyecto: **Settings → Domains & Routes → Add** → introduce `turiacup.com` (y opcionalmente `www.turiacup.com`). Como el dominio ya está en Cloudflare, el DNS se configura automáticamente.

## 6. Fotos y vídeos reales

- **Fotos**: ✅ hecho — `public/img/hero/hero-bg.jpg` y `public/img/gallery/gallery-1..8.jpg`, seleccionadas del archivo oficial del torneo (WAVESPRO MEDIA)
- **Vídeos**: pendiente. Cuando haya material, sustituye los `.video-placeholder` en `public/index.html` por un iframe embed de YouTube/Vimeo, ej.:
  ```html
  <div class="video-item">
    <iframe src="https://www.youtube.com/embed/VIDEO_ID" allowfullscreen></iframe>
  </div>
  ```

## Ver las inscripciones recibidas

```bash
wrangler d1 execute turiacup-db --remote --command="SELECT * FROM inscripciones ORDER BY created_at DESC"
```

## 7. Notificación por email de cada inscripción

✅ Ya configurado y verificado en producción. Cada inscripción envía un email a `info@turiacup.com` (configurable en `wrangler.toml`, variable `NOTIFY_EMAIL`) usando [Resend](https://resend.com). Pasos por si hay que repetirlos en otro proyecto o el dominio pierde la verificación:

1. Crea una cuenta gratuita en resend.com (hasta 3.000 emails/mes gratis)
2. **Domains → Add Domain** → introduce `turiacup.com`
3. Resend te da unos registros DNS (TXT/DKIM/MX) para verificar el dominio. Añádelos en el dashboard de Cloudflare, en **turiacup.com → DNS → Records** (como el dominio ya está en Cloudflare, es cuestión de copiar y pegar cada registro)
4. Espera a que el dominio aparezca como "Verified" en Resend (puede tardar unos minutos)
5. **API Keys → Create API Key** → cópiala
6. Añádela como secreto del Worker (no va en `wrangler.toml` para no exponerla en el repo):
   - Dashboard: proyecto `turiacup` → **Settings → Variables and Secrets → Add → Secret** → nombre `RESEND_API_KEY`, valor la clave de Resend
   - O por CLI: `wrangler secret put RESEND_API_KEY`

Si `RESEND_API_KEY` no está configurada, el formulario sigue funcionando con normalidad (solo guarda en D1) — el envío de email es silencioso y no bloquea la inscripción si falla.

## 8. Configurar el panel de administración del torneo

El panel (`/admin.html`) usa un único usuario admin con contraseña compartida. Hacen falta dos secretos del Worker (igual que `RESEND_API_KEY`, no van en `wrangler.toml`):

```bash
wrangler secret put ADMIN_PASSWORD
wrangler secret put SESSION_SECRET
```

- `ADMIN_PASSWORD`: la contraseña de acceso al panel.
- `SESSION_SECRET`: una cadena aleatoria larga (p. ej. `openssl rand -hex 32`) usada para firmar la cookie de sesión. Cámbiala y todas las sesiones activas se invalidan.

Para probar en local, crea un fichero `.dev.vars` en la raíz (ya está en `.gitignore`, no se sube al repo):

```
ADMIN_PASSWORD=tu-contraseña-local
SESSION_SECRET=cualquier-cadena-larga-de-prueba
```

Con eso, `wrangler dev` levanta el panel en `http://localhost:8787/admin.html`.

### Uso del panel

1. **Equipos**: alta/edición/baja, con categoría (U9-U12), grupo de fase de grupos y ciudad.
2. **Plantillas**: selecciona un equipo y sube su Excel (descarga el modelo desde el propio panel — columnas Dorsal, Nombre, Apellidos, Fecha de nacimiento, DNI). Cada subida sustituye la plantilla completa; los datos ya importados se pueden corregir fila a fila sin volver a subir el fichero. El DNI nunca se muestra en las páginas públicas.
3. **Partidos**: alta de partido (categoría, fase — grupos u Oro/Plata/Bronce —, grupo o ronda, equipos, fecha, sede) y registro de resultado con los goleadores de cada equipo; los goles quedan asociados al perfil público de cada jugador. La clasificación de cada grupo se calcula automáticamente a partir de los partidos jugados, no hace falta mantenerla a mano.
4. **Importar**: para cargas grandes. Pegas la lista de equipos copiada de Excel (Nombre · Categoría ·
   Grupo · Ciudad, separados por tabulador o punto y coma) y los crea todos de una vez; el botón
   «Comprobar sin guardar» te enseña antes qué se va a crear. Repetir el mismo pegado no duplica nada:
   los equipos que ya existen se detectan (ignorando acentos y mayúsculas) y se dejan como están.
   Debajo, la subida de plantillas en lote: seleccionas todos los Excel de los clubes a la vez, el panel
   propone a qué equipo va cada fichero por su nombre (p. ej. `cf-inter-san-jose-u11.xlsx`), corriges lo
   que haga falta en el desplegable y las sube todas seguidas.
5. **Entregas**: los enlaces privados de los clubes y el control del plazo (ver más abajo).
6. **Publicación**: el interruptor de modo interno (ver más abajo).
7. **Entradas**: venta de entradas con Stripe (ver más abajo).

## Que cada club rellene su propia plantilla

En vez de perseguir Excels por email, cada equipo tiene su **enlace privado**:

```
turiacup.com/plantilla/cf-inter-san-jose-u10-2026-k7m4x9
```

Lleva el nombre del club, la categoría y el año para que se reconozca de un vistazo, y termina en un
**código aleatorio de 6 caracteres**. Ese código es lo que lo protege: sin él la dirección no existe, así
que nadie puede adivinar el enlace de otro club y ver datos de menores. Manda a cada club solo el suyo.

Al abrirlo, el club ve el nombre de su equipo y dos tablas que rellena en la propia web: **jugadores**
(dorsal, nombre, apellidos, fecha de nacimiento y DNI) y **cuerpo técnico** (nombre, apellidos, cargo y
DNI). Nombre, apellidos y **fecha de nacimiento son obligatorios**: sin ellos no deja guardar. El DNI se
pide como obligatorio en la pantalla, pero si falta en algún jugador solo avisa y deja continuar, para que
un club que no lo tenga a mano pueda entregar igualmente. Le da a guardar y queda grabado en su equipo. Puede volver con el mismo enlace las veces que
quiera para corregir o completar; cada guardado sustituye lo anterior.

En la pestaña **Entregas** del panel:

- **Generar los enlaces que falten**: crea el enlace de los equipos que aún no tienen uno. Los que ya
  existen no se tocan, así que se puede pulsar tantas veces como haga falta según vayas añadiendo equipos.
- **La lista de quién ha entregado y quién no**, con la fecha de la última vez que guardaron y cuántos
  jugadores y técnicos tiene cada equipo.
- **Copiar lista para el correo**: copia todos los enlaces como «equipo · categoría · enlace» para pegarlos
  en Excel y hacer el envío masivo.
- **Cerrar el plazo**: un botón. A partir de ahí los clubes siguen viendo su plantilla pero ya no pueden
  modificarla (pensado para el día antes del torneo). Se puede volver a abrir cuando quieras. Tú sí puedes
  seguir editando cualquier plantilla desde la pestaña Plantillas, con el plazo abierto o cerrado.

**Datos de menores en las páginas públicas**: no se publica ni el DNI ni la fecha de nacimiento. De la
fecha solo sale el **año** (suficiente para ver que un jugador encaja en su categoría), y ni siquiera viaja
la fecha completa en la respuesta de la API. El dato completo solo se ve desde el panel y desde el enlace
privado del propio club. En la ficha pública del equipo aparecen la plantilla (dorsal, nombre y año) y el
cuerpo técnico con su cargo.

## Modo interno: preparar el torneo antes de publicarlo

El módulo de torneo tiene un interruptor global, en la pestaña **Publicación** del panel de admin:

- **🔒 Modo interno** (valor de fábrica): puedes crear equipos, asignar grupos, subir plantillas y cargar
  el calendario con tranquilidad. Quien entre en `turiacup.com/torneo.html` verá un aviso de
  «Próximamente», y las fichas de equipo y de jugador tampoco se abren desde fuera. Tú, con la sesión de
  admin iniciada en ese mismo navegador, sigues viendo todo el torneo con un aviso naranja de «vista
  interna», así que puedes revisarlo tal y como quedará.
- **🌍 Publicado**: equipos, grupos, plantillas, calendario, resultados y clasificaciones pasan a ser
  visibles para todo el mundo.

Se cambia con un botón y tiene efecto inmediato, sin desplegar nada. Se puede volver atrás en cualquier
momento (vuelve a ocultarlo todo, no se borra nada). La landing y el formulario de inscripción funcionan
igual en los dos modos: este interruptor no los afecta.

El estado se guarda en la tabla `settings` de D1 (`torneo_publico` = `0` o `1`), que se crea con
`schema_ajustes.sql` en el paso 1. Si esa tabla no existiera, el torneo se comporta como no publicado.

## Venta de entradas y control de acceso

- **Público**: compra en `turiacup.com/entradas.html` y paga con Stripe. Ve sus entradas al momento en un enlace
  privado (`/entradas/<código>`), que también le llega por email y por WhatsApp, con botones para guardarlas como imagen en el
  móvil y para mandárselas por WhatsApp. Si no le llega el email: `turiacup.com/recuperar-entradas.html`.
- **PDF**: el email lleva **un PDF por entrada** adjunto (para reenviar a cada persona la suya) y el WhatsApp, el PDF
  con todas. En la página de las entradas hay «Descargar PDF» y, en cada entrada, **«Enviar esta entrada»**: manda
  por WhatsApp un enlace propio (`/e/<número>-<firma>`) que solo enseña esa entrada.
- **Cada entrada** lleva un QR y un **número de 9 cifras** (el último es de control: si se teclea mal, el escáner
  dice «número mal escrito») y un **número de rifa** correlativo. Vale para las tres instalaciones y todos los días.
- **Puerta**: `turiacup.com/control-acceso.html` en el móvil del personal (ver más abajo).
- **Panel → Entradas**: venta, gente dentro por instalación, ajustes de la puerta, informe del día (entradas por
  hora y cuadre de caja), tipos de entrada, invitaciones, rifa y pedidos.

### Puesta en marcha (una sola vez)

1. **Cuenta de Stripe** a nombre de quien cobra (club, asociación o empresa), con su cuenta bancaria.
2. **Tablas**: `wrangler d1 execute turiacup-db --remote --file=./schema_entradas.sql`
   (si se te olvida, el Worker las crea solo la primera vez).
3. **Secretos del Worker**:
   ```bash
   wrangler secret put STRIPE_SECRET_KEY
   wrangler secret put STRIPE_WEBHOOK_SECRET
   wrangler secret put PUERTA_PASSWORD
   ```
   - `STRIPE_SECRET_KEY`: Stripe → Desarrolladores → Claves de API → «Clave secreta». Empieza con la de modo de
     prueba (`sk_test_…`, tarjeta `4242 4242 4242 4242`) y cámbiala por la real (`sk_live_…`) al abrir la venta.
   - `STRIPE_WEBHOOK_SECRET`: Stripe → Desarrolladores → Webhooks → «Añadir destino», URL
     `https://turiacup.com/api/stripe/webhook`, eventos `checkout.session.completed`,
     `checkout.session.async_payment_succeeded`, `checkout.session.expired` y `charge.refunded`; copia el
     «Secreto de firma» (`whsec_…`). Al pasar a modo real hay que crear el webhook otra vez en modo real.
   - `PUERTA_PASSWORD`: la contraseña que se da al personal de control de accesos. Solo abre el escáner.
4. En el panel → **Entradas**: crea la «Entrada general» (10 €), pon el tiempo mínimo entre entradas y las horas
   de cierre, y pulsa «Abrir la venta por la web». Con la venta abierta aparece «Entradas» en la portada.

### En la puerta

- Cada persona entra en `control-acceso.html` con **su nombre** y la contraseña de la puerta (el nombre sale en el
  cuadre de caja), elige la **instalación** y el modo **ENTRADA** o **SALIDA**.
- **Entrada**: verde = puede entrar. Naranja = «Todavía no»: no ha pasado el tiempo mínimo desde su última entrada
  (en cualquier instalación) y dice a qué hora podrá. Rojo = no existe, anulada (reembolsada) o número mal escrito.
- **Salida** (opcional): escanear la salida o, si hay mucho lío, el botón grande **+1 SALIDA (sin escanear)**.
  Solo sirve para contar la gente que hay dentro.
- **Lectura seguida**: la cámara no se cierra entre una entrada y otra. El resultado sale en una franja de color
  debajo de la imagen (verde «OK · Puede entrar», naranja «Todavía no · a las 11:42», rojo si no vale) y en una lista
  con las últimas 6 lecturas. El mismo QR delante de la cámara no se vuelve a leer en 10 segundos. «Deshacer» en la
  franja anula la última lectura si fue por error.
- La **cámara se apaga sola** al minuto sin leer nada (toque para encenderla): ahorra mucha batería.
- **Buscar persona** por nombre, email, teléfono o número, para quien no encuentra su entrada.
- **Venta en puerta** (efectivo o datáfono propio, sin banco): número de entradas, email del comprador (obligatorio)
  y forma de pago. Se le envían las entradas por email y **hay que escanearle el QR que le llega** para que entre.
  Si no le llega, desde la misma pantalla se corrige el email y se reenvía.
- **Sin conexión**: el móvil guarda la lista de entradas y, si se cae internet, sigue validando (el punto de arriba
  a la derecha se pone rojo) y sube los escaneos al volver. La venta en puerta y la búsqueda sí necesitan internet.

### Gente dentro (aproximada)

Cada QR cuenta una vez, en la instalación donde entró por última vez. Volver a entrar o entrar en otra instalación
cuenta como salida de la anterior. Las salidas (escaneadas o con el +1) restan. A la hora de cierre de cada
instalación vuelve a 0. Se lleva con contadores (`entradas_aforo`) para no leer todos los escaneos en cada consulta.

### Invitaciones, rifa y devoluciones

- **Invitaciones**: panel → Entradas → Invitaciones. Entradas gratis con QR; con email se envían, sin email te da
  el enlace para mandarlo tú.
- **Rifa**: «Sortear» elige un número al azar entre las entradas válidas (por defecto solo las que han entrado hoy,
  sin invitaciones). Quien ya ha salido no repite. «No se presentó» deja volver a sortear ese premio.
- **Devoluciones** de compras por la web: desde el panel de Stripe. Un reembolso completo anula solas las entradas.

### Envío por WhatsApp (Twilio)

Las entradas se envían por **email y por WhatsApp** al móvil que pone el comprador (en la web es obligatorio; en la
puerta y en las invitaciones, opcional). Si falta la configuración de Twilio, solo se envían por email y el panel
lo avisa. En la lista de pedidos se ve si el WhatsApp llegó a enviarse y hay botón «Reenviar WhatsApp».

Puesta en marcha (una sola vez, lo hace quien gestione el club):

1. **Cuenta en Twilio** (twilio.com) y, desde ella, **número de WhatsApp**: Twilio da un número virtual; no hace
   falta contratar una línea ni tener una SIM.
2. **Verificación del club en Meta** (Meta Business Manager): nombre legal y CIF del club, dirección, web
   (`turiacup.com`) y un documento oficial a nombre del club (por ejemplo, el certificado de inscripción en el
   registro de entidades deportivas o los estatutos con el CIF). Twilio guía el proceso. Tarda de unos días a
   varias semanas: conviene empezar ya. Sin verificar, Meta deja enviar a unas 250 personas distintas al día.
3. **Plantilla del mensaje** (categoría «Utilidad», idioma español), en Twilio → Content Template Builder, de tipo
   **con documento** (el PDF de las entradas va adjunto):
   - Documento (cabecera): `https://turiacup.com/entradas/{{4}}`
   - Texto:
     > Hola {{1}}, aquí tienes tus {{2}} para la Turia Cup en el PDF adjunto. Si las quieres descargar de manera individual o enviar cada una a quien vaya a usarla, entra en este enlace: {{3}} Enséñalas en la puerta desde el móvil o impresas.

   `{{1}}` = nombre, `{{2}}` = «2 entradas», `{{3}}` = enlace a las entradas, `{{4}}` = el PDF (`<código>.pdf`).
   Cuando Meta la apruebe, copia su identificador (`HX…`).
4. **Secretos del Worker**:
   ```bash
   wrangler secret put TWILIO_ACCOUNT_SID
   wrangler secret put TWILIO_AUTH_TOKEN
   wrangler secret put TWILIO_WHATSAPP_FROM   # el número de WhatsApp, con prefijo: +34…
   wrangler secret put TWILIO_PLANTILLA_SID   # el HX… de la plantilla aprobada
   ```

Coste: unos 0,02 € por mensaje (tarifa de Meta + Twilio) y el número virtual.

### Copia de pruebas (pago simulado)

Con la variable `PAGO_SIMULADO = "1"` la compra no pasa por Stripe: sale una pantalla «Pago simulado» con un botón
que da el pedido por pagado. Es para una copia de la web con su propia base de datos, para que la organización
pruebe todo sin pagar. **Nunca** en la web real.

## Próximos pasos (fuera del alcance actual)

- Cruces concretos de la fase final (semifinales/final de Oro, Plata y Bronce) — el modelo de datos ya soporta las 3 secciones, falta definir el formato exacto
- Gestión de campos y horarios
- Panel de administración para ver/exportar inscripciones sin usar la CLI
