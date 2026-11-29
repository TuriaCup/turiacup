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

## Venta de entradas (Stripe)

El público compra en `turiacup.com/entradas.html`, paga en la pasarela de Stripe y recibe un email con un
enlace privado (`/entradas/<código>`) donde están sus entradas, cada una con su QR. En la puerta se escanean
con el móvil desde `/control-acceso.html` (hay que haber entrado antes en el panel de admin con la contraseña).

### Puesta en marcha (una sola vez)

1. **Cuenta de Stripe** a nombre de quien cobra (club, asociación o empresa), con su cuenta bancaria.
2. **Tablas**: `wrangler d1 execute turiacup-db --remote --file=./schema_entradas.sql`
   (si se te olvida, el Worker las crea solo la primera vez).
3. **Clave secreta**: en Stripe → Desarrolladores → Claves de API, copia la «Clave secreta» y guárdala:
   ```bash
   wrangler secret put STRIPE_SECRET_KEY
   ```
   Empieza con la de **modo de prueba** (`sk_test_…`): todo funciona igual pero sin cobrar de verdad
   (tarjeta `4242 4242 4242 4242`). Cuando esté probado, cámbiala por la real (`sk_live_…`).
4. **Avisos de Stripe (webhook)**: en Stripe → Desarrolladores → Webhooks → «Añadir destino»:
   - URL: `https://turiacup.com/api/stripe/webhook`
   - Eventos: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
     `checkout.session.expired` y `charge.refunded`.
   - Copia el «Secreto de firma» (`whsec_…`) y guárdalo:
     ```bash
     wrangler secret put STRIPE_WEBHOOK_SECRET
     ```
   El webhook es de prueba o real según el modo de Stripe: al pasar a real hay que crearlo otra vez en modo real.
5. En el panel → **Entradas**: crea los tipos de entrada (nombre, precio, límite opcional, si es abono)
   y pulsa «Abrir la venta». Con la venta abierta aparece el enlace «Entradas» en la landing.

### Cómo funciona

- **Tipos de entrada**: una entrada normal vale para entrar una vez. Un **abono** vale para entrar una vez
  cada día. Un tipo con entradas vendidas no se puede borrar, solo desactivar.
- **Límite de unidades**: cuenta lo vendido más los pagos en curso (se reservan 35 minutos, lo que dura
  la sesión de pago).
- **Confirmación del pago**: llega por el webhook y, además, la página de «gracias» se lo pregunta a Stripe.
  Lo que llegue primero genera las entradas y manda el email (nunca se duplican).
- **Puerta**: verde = válida (queda registrada), naranja = ya usada (dice cuándo entró), rojo = no existe o
  reembolsada. Si se escanea una por error, «Deshacer». También se puede teclear el código.
- **Devoluciones**: desde el panel de Stripe. Un reembolso completo anula solo las entradas de ese pedido.
- **Comisiones**: solo las de Stripe por cada pago. No hay cuota fija.

### Pendiente de la venta de entradas (acordado, sin hacer)

Se hará si el comité decide seguir adelante:

1. **Contraseña solo para la puerta**: una segunda contraseña que únicamente abre el escáner.
2. **Entrada general** válida todos los días; desaparece la distinción normal/abono.
3. **Tiempo mínimo entre entradas** configurable en el panel (por defecto 20 min). Pasado ese tiempo puede volver a entrar.
4. **Modo Entrada / Salida** en el escáner. La salida es opcional: solo sirve para contar la gente que hay dentro.
5. **Modo sin conexión**: el escáner valida aunque se caiga internet y se sincroniza al volver.
6. **Ahorro de batería**: la cámara del escáner se apaga sola si no se usa.
7. **Que las entradas lleguen sí o sí**:
   - botones «Guardar en mi móvil» y «Enviarme las entradas por WhatsApp» (enlace `wa.me`, gratis);
   - revisar SPF/DKIM/DMARC de `turiacup.com` en Resend;
   - página «¿No te han llegado tus entradas?» que reenvía el enlace al email.
8. **Buscar en la puerta** por nombre, email o teléfono y validar desde ahí.
9. **Código numérico para teclear** si falla la cámara: 9 dígitos con el último de control (p. ej. `482 913 057`),
   impreso bajo el QR y válido igual que el QR.
10. **Número de rifa** por entrada, correlativo y corto (p. ej. `Nº 0427`), distinto del código de acceso (el de
    acceso es secreto; el de rifa se puede decir en voz alta). Botón «Sortear» en el panel.

11. **Invitaciones gratuitas** generadas desde el panel (patrocinadores, árbitros, familias), con QR y sin pago.
12. **Venta en la puerta** sin acuerdo con el banco: cartel con QR a la web de compra (pago con Stripe en el móvil
    del asistente) y, para efectivo o datáfono propio, botón «Venta en puerta» en el escáner: el personal pone
    cuántas entradas y el email del comprador (nombre y teléfono opcionales), marca efectivo o tarjeta, y el
    sistema crea el pedido ya pagado y envía las entradas por email como una compra normal («Vender y enviar»).
    NO se marcan como usadas: el comprador tiene que enseñar el QR que le ha llegado y se escanea como cualquier
    otra entrada (así se comprueba en el momento que el email llega y funciona). El email es obligatorio. Si no
    llega, desde la misma pantalla se corrige el email y se reenvía. Cuadre de caja por puesto y por persona
    de la puerta en el panel.
13. **Gráfica de entradas por hora** en el panel.
14. **Gente en cada instalación en cada momento**: cada móvil de puerta se asigna a una instalación; el panel muestra
    cuántas personas hay en cada una. Son tres y la entrada general vale para todas:
    - Campo Municipal de Beniferri
    - Instalaciones Cracks
    - Resort Mas Camarena

    Horas de cierre (para la puesta a cero): pendientes; se podrán cambiar desde el panel.
15. **Salidas sin escanear**:
    - entrar en otra instalación o volver a entrar cuenta como salida de la anterior;
    - puesta a cero automática a la hora de cierre de cada instalación;
    - modo «Contador de salidas»: botón grande +1 por persona que sale, sin escanear QR.

Descartado: Apple Wallet / Google Wallet (no se abrirán cuentas de desarrollador), aforo máximo, códigos de
descuento y exportar a Excel (de momento).

## Próximos pasos (fuera del alcance actual)

- Cruces concretos de la fase final (semifinales/final de Oro, Plata y Bronce) — el modelo de datos ya soporta las 3 secciones, falta definir el formato exacto
- Gestión de campos y horarios
- Panel de administración para ver/exportar inscripciones sin usar la CLI
