// Venta de entradas: tablas, números de entrada, creación de entradas, email al comprador y aforo.

import { escapeHtml } from './http.js';
import { enviarWhatsapp, whatsappConfigurado } from './whatsapp.js';
import { pdfEntradas, base64 } from './pdf.js';

// --- Enlace propio de cada entrada (/e/<numero>-<firma>): para reenviar a otra persona solo la suya ---

async function firma(env, numero) {
  const clave = await crypto.subtle.importKey('raw', new TextEncoder().encode(`${env.SESSION_SECRET}:entrada`),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', clave, new TextEncoder().encode(numero)));
  let s = '';
  for (const b of sig.slice(0, 9)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_');
}

export async function tokenEntrada(env, numero) {
  return `${numero}-${await firma(env, numero)}`;
}

/** «852232461-AbC…» → el número si la firma cuadra, o null. */
export async function leerTokenEntrada(env, token) {
  const m = /^(\d{9})-([A-Za-z0-9_-]{12})$/.exec(token || '');
  if (!m || !env.SESSION_SECRET) return null;
  return (await firma(env, m[1])) === m[2] ? m[1] : null;
}

/** Entradas de un pedido listas para el PDF: [{ numero, rifa, tipo, anulada }]. */
export async function entradasParaPdf(env, pedidoId) {
  const { results } = await env.DB.prepare(
    'SELECT numero, rifa, tipo_nombre AS tipo, anulada FROM entradas WHERE pedido_id = ? ORDER BY id'
  ).bind(pedidoId).all();
  return results;
}

const ALFABETO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // sin 0/O ni 1/I/L, que se confunden al leerlos
export const METODOS_PUERTA = ['efectivo', 'tarjeta'];

const TABLAS = [
  `CREATE TABLE IF NOT EXISTS entradas_tipos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL,
    descripcion TEXT,
    precio_cents INTEGER NOT NULL,
    stock INTEGER,
    activo INTEGER NOT NULL DEFAULT 1,
    orden INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS entradas_pedidos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo TEXT NOT NULL UNIQUE,
    nombre TEXT NOT NULL,
    email TEXT,
    telefono TEXT,
    total_cents INTEGER NOT NULL,
    estado TEXT NOT NULL DEFAULT 'pendiente',
    metodo TEXT NOT NULL DEFAULT 'stripe',
    vendido_por TEXT,
    instalacion TEXT,
    nota TEXT,
    stripe_session_id TEXT,
    stripe_payment_intent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    paid_at TEXT,
    email_enviado_at TEXT,
    whatsapp_enviado_at TEXT,
    whatsapp_error TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_entradas_pedidos_session ON entradas_pedidos(stripe_session_id)',
  'CREATE INDEX IF NOT EXISTS idx_entradas_pedidos_pi ON entradas_pedidos(stripe_payment_intent)',
  'CREATE INDEX IF NOT EXISTS idx_entradas_pedidos_email ON entradas_pedidos(email)',
  `CREATE TABLE IF NOT EXISTS entradas_lineas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pedido_id INTEGER NOT NULL REFERENCES entradas_pedidos(id) ON DELETE CASCADE,
    tipo_id INTEGER NOT NULL,
    nombre TEXT NOT NULL,
    precio_cents INTEGER NOT NULL,
    cantidad INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS entradas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pedido_id INTEGER NOT NULL REFERENCES entradas_pedidos(id) ON DELETE CASCADE,
    tipo_id INTEGER NOT NULL,
    tipo_nombre TEXT NOT NULL,
    numero TEXT NOT NULL UNIQUE,
    rifa INTEGER UNIQUE,
    anulada INTEGER NOT NULL DEFAULT 0,
    ultima_entrada TEXT,
    estado_dia TEXT,
    estado_inst TEXT,
    actualizada_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  'CREATE INDEX IF NOT EXISTS idx_entradas_actualizada ON entradas(actualizada_at)',
  `CREATE TABLE IF NOT EXISTS entradas_aforo (
    dia TEXT NOT NULL,
    instalacion TEXT NOT NULL,
    dentro INTEGER NOT NULL DEFAULT 0,
    reentradas INTEGER NOT NULL DEFAULT 0,
    anon INTEGER NOT NULL DEFAULT 0,
    entradas INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (dia, instalacion)
  )`,
  `CREATE TABLE IF NOT EXISTS entradas_accesos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entrada_id INTEGER NOT NULL REFERENCES entradas(id) ON DELETE CASCADE,
    tipo TEXT NOT NULL DEFAULT 'entrada',
    instalacion TEXT,
    portero TEXT,
    dia TEXT NOT NULL,
    momento TEXT NOT NULL,
    uid TEXT UNIQUE,
    offline INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  'CREATE INDEX IF NOT EXISTS idx_entradas_accesos_entrada ON entradas_accesos(entrada_id)',
  'CREATE INDEX IF NOT EXISTS idx_entradas_accesos_dia ON entradas_accesos(dia)',
  `CREATE TABLE IF NOT EXISTS entradas_salidas_anonimas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instalacion TEXT NOT NULL,
    n INTEGER NOT NULL,
    portero TEXT,
    dia TEXT NOT NULL,
    momento TEXT NOT NULL,
    uid TEXT UNIQUE
  )`,
  `CREATE TABLE IF NOT EXISTS rifa_sorteos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entrada_id INTEGER NOT NULL,
    rifa INTEGER NOT NULL,
    premio TEXT,
    anulado INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
];

let tablasListas = false;
export async function ensureEntradasTables(env) {
  if (tablasListas) return;
  await env.DB.batch(TABLAS.map((sql) => env.DB.prepare(sql)));
  tablasListas = true;
}

export function codigoAleatorio(longitud) {
  const bytes = new Uint8Array(longitud);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => ALFABETO[b % ALFABETO.length]).join('');
}

// --- Número de entrada: 9 cifras, la última de control (Luhn) para cazar erratas al teclearlo ---

function digitoControl(ocho) {
  let suma = 0;
  for (let i = 0; i < ocho.length; i++) {
    let d = Number(ocho[ocho.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    suma += d;
  }
  return String((10 - (suma % 10)) % 10);
}

export function numeroAleatorio() {
  const bytes = new Uint32Array(2);
  crypto.getRandomValues(bytes);
  const ocho = String(10000000 + (bytes[0] % 90000000)); // sin ceros delante: siempre 8 cifras
  return ocho + digitoControl(ocho);
}

/** Lo que llegue (del QR «TC-482913057» o tecleado «482 913 057») → { numero } o { error: 'mal_escrito' }. */
export function normalizarNumero(texto) {
  const limpio = String(texto || '').toUpperCase().replace(/^TC-/, '').replace(/\D/g, '');
  if (limpio.length !== 9) return { error: 'mal_escrito' };
  if (digitoControl(limpio.slice(0, 8)) !== limpio[8]) return { error: 'mal_escrito' };
  return { numero: limpio };
}

export function numeroBonito(n) {
  return `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
}

// --- Fechas en hora de Valencia ---

export function diaMadrid(fecha = new Date()) {
  return fecha.toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
}

export function horaMadrid(fecha = new Date()) {
  return fecha.toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Momento en el formato de SQLite (UTC): 'AAAA-MM-DD HH:MM:SS'. */
export function momentoSql(fecha = new Date()) {
  return fecha.toISOString().slice(0, 19).replace('T', ' ');
}

export function desdeSql(texto) {
  return new Date(`${String(texto).replace(' ', 'T')}Z`);
}

export function formatEuros(cents) {
  return `${(cents / 100).toFixed(2).replace('.', ',')} €`;
}

// --- Pedidos y entradas ---

export async function getPedidoPorCodigo(env, codigo) {
  await ensureEntradasTables(env);
  return env.DB.prepare('SELECT * FROM entradas_pedidos WHERE codigo = ?').bind(codigo).first();
}

export async function getLineas(env, pedidoId) {
  const { results } = await env.DB.prepare(
    'SELECT tipo_id, nombre, precio_cents, cantidad FROM entradas_lineas WHERE pedido_id = ? ORDER BY id'
  ).bind(pedidoId).all();
  return results;
}

export async function getEntradasDePedido(env, pedidoId) {
  const { results } = await env.DB.prepare(
    `SELECT e.id, e.numero, e.rifa, e.tipo_nombre, e.anulada,
            (SELECT COUNT(*) FROM entradas_accesos a WHERE a.entrada_id = e.id AND a.tipo = 'entrada') AS accesos
     FROM entradas e WHERE e.pedido_id = ? ORDER BY e.id`
  ).bind(pedidoId).all();
  return results;
}

/**
 * Crea una entrada por cada unidad de las líneas del pedido, con su número de 9 cifras y el siguiente número de
 * rifa. Va en un solo lote (transacción), así que dos pedidos a la vez no repiten número de rifa. Si por
 * casualidad sale un número de entrada repetido, el lote falla entero y se reintenta con números nuevos.
 */
export async function crearEntradas(env, pedidoId, lineas) {
  for (let intento = 0; intento < 4; intento++) {
    const sentencias = [];
    for (const l of lineas) {
      for (let i = 0; i < l.cantidad; i++) {
        sentencias.push(env.DB.prepare(
          `INSERT INTO entradas (pedido_id, tipo_id, tipo_nombre, numero, rifa)
           VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(rifa), 0) + 1 FROM entradas))`
        ).bind(pedidoId, l.tipo_id, l.nombre, numeroAleatorio()));
      }
    }
    if (!sentencias.length) return;
    try {
      await env.DB.batch(sentencias);
      return;
    } catch (err) {
      if (intento === 3) throw err;
    }
  }
}

/**
 * Marca el pedido como pagado y crea sus entradas. Es idempotente: si el aviso de Stripe y la página de
 * «gracias» llegan a la vez, solo el primero que cambia el estado crea las entradas y manda el email.
 */
export async function confirmarPedido(env, pedido, { paymentIntent, origen }) {
  const res = await env.DB.prepare(
    `UPDATE entradas_pedidos SET estado = 'pagado', paid_at = datetime('now'),
            stripe_payment_intent = COALESCE(?, stripe_payment_intent)
     WHERE id = ? AND estado = 'pendiente'`
  ).bind(paymentIntent || null, pedido.id).run();
  if (!res.meta || res.meta.changes !== 1) return false;

  await crearEntradas(env, pedido.id, await getLineas(env, pedido.id));
  await enviarEntradas(env, { ...pedido, estado: 'pagado' }, origen);
  return true;
}

/**
 * Pedido que no pasa por Stripe (venta en la puerta o invitación): se crea ya pagado, con sus entradas.
 * Devuelve el pedido tal como queda en la base de datos.
 */
export async function crearPedidoDirecto(env, { nombre, email, telefono, lineas, metodo, vendidoPor, instalacion, nota }) {
  const total = lineas.reduce((s, l) => s + l.precio_cents * l.cantidad, 0);
  const codigo = codigoAleatorio(20);
  const pedido = await env.DB.prepare(
    `INSERT INTO entradas_pedidos (codigo, nombre, email, telefono, total_cents, estado, metodo, vendido_por, instalacion,
                                   nota, paid_at)
     VALUES (?, ?, ?, ?, ?, 'pagado', ?, ?, ?, ?, datetime('now')) RETURNING *`
  ).bind(codigo, nombre, email || null, telefono || null, total, metodo, vendidoPor || null, instalacion || null,
    nota || null).first();
  await env.DB.batch(lineas.map((l) => env.DB.prepare(
    'INSERT INTO entradas_lineas (pedido_id, tipo_id, nombre, precio_cents, cantidad) VALUES (?, ?, ?, ?, ?)'
  ).bind(pedido.id, l.tipo_id, l.nombre, l.precio_cents, l.cantidad)));
  await crearEntradas(env, pedido.id, lineas);
  return pedido;
}

/** Manda las entradas por los dos canales: email y WhatsApp (si hay móvil). Devuelve { email, whatsapp }. */
export async function enviarEntradas(env, pedido, origen) {
  const [email, whatsapp] = await Promise.all([
    enviarEmailEntradas(env, pedido, origen),
    enviarWhatsappEntradas(env, pedido, origen),
  ]);
  return { email, whatsapp };
}

/** WhatsApp con la plantilla aprobada: {{1}} nombre, {{2}} cuántas entradas, {{3}} enlace. */
export async function enviarWhatsappEntradas(env, pedido, origen) {
  if (!pedido.telefono || !whatsappConfigurado(env)) return false;
  const { results } = await env.DB.prepare('SELECT SUM(cantidad) AS n FROM entradas_lineas WHERE pedido_id = ?')
    .bind(pedido.id).all();
  const n = results[0]?.n || 1;
  const r = await enviarWhatsapp(env, pedido.telefono, {
    1: String(pedido.nombre).split(' ')[0].slice(0, 40),
    2: n === 1 ? '1 entrada' : `${n} entradas`,
    3: `${origen}/entradas/${pedido.codigo}`,
    4: `${pedido.codigo}.pdf`, // la plantilla lleva el PDF como documento: https://turiacup.com/entradas/{{4}}
  });
  await env.DB.prepare(
    `UPDATE entradas_pedidos SET whatsapp_enviado_at = CASE WHEN ? THEN datetime('now') ELSE whatsapp_enviado_at END,
       whatsapp_error = ? WHERE id = ?`
  ).bind(r.ok ? 1 : 0, r.ok ? null : r.error, pedido.id).run();
  return r.ok;
}

export async function enviarEmailEntradas(env, pedido, origen) {
  if (!env.RESEND_API_KEY || !env.FROM_EMAIL || !pedido.email) return false;

  const lineas = await getLineas(env, pedido.id);
  const enlace = `${origen}/entradas/${pedido.codigo}`;
  const invitacion = pedido.metodo === 'invitacion';
  // Un PDF por entrada, para que cada uno pueda reenviar la suya, y el enlace propio de cada una.
  const entradas = await entradasParaPdf(env, pedido.id);
  const adjuntos = entradas.map((e, i) => ({
    filename: entradas.length === 1 ? 'Turia-Cup-entrada.pdf' : `Turia-Cup-entrada-${i + 1}-de-${entradas.length}.pdf`,
    content: base64(pdfEntradas([e], { comprador: pedido.nombre, desde: i, total: entradas.length })),
  }));
  const enlacesSueltos = entradas.length > 1 ? await Promise.all(entradas.map(async (e, i) =>
    `<li>Entrada ${i + 1}: <a href="${origen}/e/${await tokenEntrada(env, e.numero)}">${origen}/e/${await tokenEntrada(env, e.numero)}</a></li>`)) : [];
  const total = lineas.reduce((s, l) => s + l.cantidad, 0);
  const resumen = lineas.map((l) => `<li>${l.cantidad} × ${escapeHtml(l.nombre)}${
    l.precio_cents ? ` — ${formatEuros(l.precio_cents * l.cantidad)}` : ''}</li>`).join('');

  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#241b12">
      <h2 style="color:#ff7900">${invitacion
        ? `${escapeHtml(pedido.nombre)}, tienes una invitación para la Turia Cup`
        : `¡Gracias por tu compra, ${escapeHtml(pedido.nombre)}!`}</h2>
      <ul>${resumen}</ul>
      ${pedido.total_cents ? `<p><strong>Total pagado:</strong> ${formatEuros(pedido.total_cents)}</p>` : ''}
      <p>${total === 1 ? 'Tu entrada' : `Tus ${total} entradas`}, con su código QR, ${total === 1 ? 'está' : 'están'} en
         este enlace. Enséñalo en la puerta desde el móvil (o imprímelo). Valen para las tres instalaciones y para
         todos los días del torneo; puedes salir y volver a entrar.</p>
      <p style="text-align:center;margin:28px 0">
        <a href="${enlace}" style="background:#ff7900;color:#fff;padding:14px 26px;border-radius:8px;text-decoration:none;font-weight:bold">
          Ver mis entradas
        </a>
      </p>
      <p style="font-size:13px;color:#6b6058">Si el botón no funciona, copia esta dirección: ${enlace}<br>
         No compartas este enlace: quien lo tenga puede usar tus entradas.</p>
      <p>También van <strong>adjuntas en PDF</strong>${entradas.length > 1 ? ', una por persona' : ''}: guárdalas, imprímelas o enséñalas desde el móvil.</p>
      ${enlacesSueltos.length ? `<p>¿Una entrada es para otra persona? Reenvíale su PDF o su enlace, que solo lleva esa entrada:</p>
      <ul style="font-size:14px">${enlacesSueltos.join('')}</ul>` : ''}
      <p style="font-size:13px;color:#6b6058">Referencia: ${escapeHtml(pedido.codigo.slice(0, 6))}
         · Dudas: <a href="mailto:info@turiacup.com">info@turiacup.com</a></p>
    </div>`;

  try {
    const res = await fetch(env.RESEND_API_BASE ? `${env.RESEND_API_BASE}/emails` : 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.FROM_EMAIL,
        to: pedido.email,
        reply_to: env.NOTIFY_EMAIL || undefined,
        subject: invitacion ? 'Tu invitación para la Turia Cup' : 'Tus entradas para la Turia Cup',
        html,
        attachments: adjuntos,
      }),
    });
    if (!res.ok) return false;
    await env.DB.prepare("UPDATE entradas_pedidos SET email_enviado_at = datetime('now') WHERE id = ?")
      .bind(pedido.id).run();
    return true;
  } catch {
    return false; // las entradas ya existen; se puede reenviar desde el panel o desde la puerta
  }
}

/** Reembolso completo hecho desde Stripe: el pedido queda reembolsado y sus entradas dejan de valer. */
export async function anularPedidoPorPaymentIntent(env, paymentIntent) {
  const pedido = await env.DB.prepare('SELECT id FROM entradas_pedidos WHERE stripe_payment_intent = ?')
    .bind(paymentIntent).first();
  if (!pedido) return false;
  await env.DB.batch([
    env.DB.prepare("UPDATE entradas_pedidos SET estado = 'reembolsado' WHERE id = ?").bind(pedido.id),
    env.DB.prepare("UPDATE entradas SET anulada = 1, actualizada_at = datetime('now') WHERE pedido_id = ?").bind(pedido.id),
  ]);
  return true;
}

// --- Gente dentro de cada instalación ---
//
// Cuenta aproximada de gente dentro de cada instalación HOY:
// - cada entrada (QR) cuenta una vez, en la instalación de su último movimiento si fue una entrada;
// - volver a entrar (en la misma u otra instalación) sin haber escaneado la salida = salió de la anterior;
// - las salidas del contador (+1 sin QR) restan, pero se descuentan las que luego «aparecen» como reentradas,
//   para no restar dos veces a la misma persona;
// - pasada la hora de cierre de una instalación, cuenta 0.
//
// Para no leer todos los escaneos del día cada vez (plan gratuito de D1: 5 M de filas leídas al día), se llevan
// contadores en `entradas_aforo` (una fila por día e instalación) y el estado de cada entrada en la propia fila de
// `entradas` (`estado_dia`, `estado_inst`). Cada escaneo en vivo los actualiza en el mismo lote. Solo cuando
// llegan escaneos hechos sin conexión, o se deshace uno, se recalcula el día entero con `recalcularDia`.

function sumarAforo(env, dia, instalacion, campos) {
  const cols = Object.keys(campos);
  return env.DB.prepare(
    `INSERT INTO entradas_aforo (dia, instalacion, ${cols.join(', ')}) VALUES (?, ?, ${cols.map(() => '?').join(', ')})
     ON CONFLICT(dia, instalacion) DO UPDATE SET ${cols.map((c) => `${c} = ${c} + excluded.${c}`).join(', ')}`
  ).bind(dia, instalacion, ...cols.map((c) => campos[c]));
}

/**
 * Escaneo en vivo: guarda el acceso y actualiza contadores y estado de la entrada en un solo lote.
 * `entrada` trae id, estado_dia y estado_inst tal como estaban antes del escaneo.
 */
export async function registrarAcceso(env, entrada, { tipo, instalacion, portero, fecha }) {
  const dia = diaMadrid(fecha);
  const momento = momentoSql(fecha);
  const dentroAntes = entrada.estado_dia === dia ? entrada.estado_inst : null;
  const sentencias = [env.DB.prepare(
    'INSERT INTO entradas_accesos (entrada_id, tipo, instalacion, portero, dia, momento) VALUES (?, ?, ?, ?, ?, ?) RETURNING id'
  ).bind(entrada.id, tipo, instalacion, portero, dia, momento)];

  if (tipo === 'entrada') {
    if (dentroAntes) sentencias.push(sumarAforo(env, dia, dentroAntes, { dentro: -1, reentradas: 1 }));
    sentencias.push(sumarAforo(env, dia, instalacion, { dentro: 1, entradas: 1 }));
    sentencias.push(env.DB.prepare(
      "UPDATE entradas SET ultima_entrada = ?, estado_dia = ?, estado_inst = ?, actualizada_at = datetime('now') WHERE id = ?"
    ).bind(momento, dia, instalacion, entrada.id));
  } else {
    if (dentroAntes) sentencias.push(sumarAforo(env, dia, dentroAntes, { dentro: -1 }));
    sentencias.push(env.DB.prepare('UPDATE entradas SET estado_dia = ?, estado_inst = NULL WHERE id = ?').bind(dia, entrada.id));
  }
  const res = await env.DB.batch(sentencias);
  return res[0].results[0].id;
}

export async function sumarSalidasSinQr(env, instalacion, n, fecha) {
  await sumarAforo(env, diaMadrid(fecha), instalacion, { anon: n }).run();
}

/** Gente dentro ahora, leyendo solo los contadores del día (3 filas). */
export async function leerAforo(env, instalaciones, ahora = new Date()) {
  const dia = diaMadrid(ahora);
  const { results } = await env.DB.prepare('SELECT * FROM entradas_aforo WHERE dia = ?').bind(dia).all();
  const por = Object.fromEntries(results.map((r) => [r.instalacion, r]));
  const hora = horaMadrid(ahora);
  return instalaciones.map((i) => {
    const a = por[i.id] || { dentro: 0, reentradas: 0, anon: 0, entradas: 0 };
    const cerrada = Boolean(i.cierre) && hora >= i.cierre;
    const salidasSinQr = Math.max(0, a.anon - a.reentradas);
    return {
      id: i.id,
      nombre: i.nombre,
      cierre: i.cierre || '',
      cerrada,
      dentro: cerrada ? 0 : Math.max(0, a.dentro - salidasSinQr),
      entradas_hoy: a.entradas,
      salidas_contador: a.anon,
    };
  });
}

/**
 * Recalcula desde cero los contadores de un día y el estado de las entradas que se movieron ese día.
 * Se usa poco (al subir escaneos hechos sin conexión o al deshacer uno), porque lee todos los escaneos del día.
 */
export async function recalcularDia(env, dia) {
  const { results: movs } = await env.DB.prepare(
    'SELECT entrada_id, tipo, instalacion, momento FROM entradas_accesos WHERE dia = ? ORDER BY momento, id'
  ).bind(dia).all();
  const { results: anon } = await env.DB.prepare(
    'SELECT instalacion, SUM(n) AS n FROM entradas_salidas_anonimas WHERE dia = ? GROUP BY instalacion'
  ).bind(dia).all();

  const aforo = {};
  const fila = (i) => (aforo[i] = aforo[i] || { dentro: 0, reentradas: 0, anon: 0, entradas: 0 });
  const dondeEsta = new Map();
  const ultimaEntrada = new Map();
  for (const m of movs) {
    const antes = dondeEsta.get(m.entrada_id);
    if (m.tipo === 'entrada') {
      fila(m.instalacion).entradas += 1;
      if (antes) fila(antes).reentradas += 1;
      dondeEsta.set(m.entrada_id, m.instalacion);
      ultimaEntrada.set(m.entrada_id, m.momento);
    } else {
      dondeEsta.set(m.entrada_id, null);
    }
  }
  for (const inst of dondeEsta.values()) if (inst) fila(inst).dentro += 1;
  for (const a of anon) fila(a.instalacion).anon = a.n || 0;

  const sentencias = [env.DB.prepare('DELETE FROM entradas_aforo WHERE dia = ?').bind(dia)];
  for (const [inst, a] of Object.entries(aforo)) {
    sentencias.push(env.DB.prepare(
      'INSERT INTO entradas_aforo (dia, instalacion, dentro, reentradas, anon, entradas) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(dia, inst, a.dentro, a.reentradas, a.anon, a.entradas));
  }
  for (const [id, inst] of dondeEsta) {
    sentencias.push(env.DB.prepare(
      `UPDATE entradas SET estado_dia = ?, estado_inst = ?,
         ultima_entrada = (SELECT MAX(momento) FROM entradas_accesos WHERE entrada_id = ? AND tipo = 'entrada'),
         actualizada_at = datetime('now') WHERE id = ?`
    ).bind(dia, inst, id, id));
  }
  for (let i = 0; i < sentencias.length; i += 100) await env.DB.batch(sentencias.slice(i, i + 100));
}
