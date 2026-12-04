// Venta de entradas: página pública de compra, pago con Stripe, avisos de Stripe y panel de admin.

import { jsonResponse, clean, parseId } from '../lib/http.js';
import {
  ventaEntradasAbierta, setVentaEntradas, getAjustesPuerta, setAjustesPuerta,
} from '../lib/ajustes.js';
import {
  crearSesionPago, leerSesionPago, verificarWebhook, stripeConfigurado, stripeEnPruebas, pagoSimulado,
} from '../lib/stripe.js';
import { normalizarTelefono, whatsappConfigurado } from '../lib/whatsapp.js';
import { escapeHtml } from '../lib/http.js';
import {
  ensureEntradasTables, codigoAleatorio, diaMadrid, getPedidoPorCodigo, getLineas, getEntradasDePedido,
  confirmarPedido, enviarEntradas, enviarEmailEntradas, enviarWhatsappEntradas, anularPedidoPorPaymentIntent, crearPedidoDirecto, leerAforo,
  desdeSql, numeroBonito, tokenEntrada, leerTokenEntrada, entradasParaPdf,
} from '../lib/entradas.js';
import { pdfEntradas } from '../lib/pdf.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_POR_PEDIDO = 20;
const MAX_INVITACIONES = 50;
const MINUTOS_RESERVA = 35; // la sesión de Stripe caduca a los 30; un pedido pendiente reserva stock hasta entonces
const TIPO_MAX_LEN = { nombre: 80, descripcion: 300 };

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function origenDe(request) {
  return new URL(request.url).origin;
}

export function emailValido(email) {
  return EMAIL_RE.test(email) && email.length <= 180;
}

/** Entradas ya vendidas (o reservadas por un pago en curso) de cada tipo. */
async function ocupadasPorTipo(env) {
  const { results } = await env.DB.prepare(
    `SELECT l.tipo_id, SUM(l.cantidad) AS n
     FROM entradas_lineas l JOIN entradas_pedidos p ON p.id = l.pedido_id
     WHERE p.estado = 'pagado'
        OR (p.estado = 'pendiente' AND p.created_at > datetime('now', ?))
     GROUP BY l.tipo_id`
  ).bind(`-${MINUTOS_RESERVA} minutes`).all();
  return new Map(results.map((r) => [r.tipo_id, r.n]));
}

function tipoPublico(t, ocupadas) {
  const quedan = t.stock == null ? null : Math.max(0, t.stock - (ocupadas.get(t.id) || 0));
  return {
    id: t.id, nombre: t.nombre, descripcion: t.descripcion, precio_cents: t.precio_cents,
    agotado: quedan === 0, quedan: quedan != null && quedan <= 20 ? quedan : null,
  };
}

export async function tiposActivos(env) {
  await ensureEntradasTables(env);
  const { results } = await env.DB.prepare('SELECT * FROM entradas_tipos WHERE activo = 1 ORDER BY orden, id').all();
  return results;
}

// --- Público ---

export async function handleGetTiposEntrada(request, env) {
  // `publicado: true` deja que la caché del borde (conCache) guarde esta respuesta 15 s: la portada la pide siempre.
  const abierta = await ventaEntradasAbierta(env);
  if (!abierta || !stripeConfigurado(env)) return jsonResponse({ publicado: true, abierta: false, tipos: [] });

  const tipos = await tiposActivos(env);
  const ocupadas = await ocupadasPorTipo(env);
  return jsonResponse({
    publicado: true, abierta: true, pruebas: stripeEnPruebas(env), tipos: tipos.map((t) => tipoPublico(t, ocupadas)),
  });
}

export async function handleComprarEntradas(request, env) {
  if (!(await ventaEntradasAbierta(env)) || !stripeConfigurado(env)) {
    return jsonResponse({ error: 'La venta de entradas no está abierta.' }, 400);
  }
  const payload = await readJson(request);
  if (!payload) return jsonResponse({ error: 'Solicitud inválida.' }, 400);
  if (clean(payload.website)) return jsonResponse({ error: 'Solicitud inválida.' }, 400); // honeypot

  const nombre = clean(payload.nombre);
  const email = clean(payload.email).toLowerCase();
  const telefono = normalizarTelefono(payload.telefono);
  if (!nombre || !email) return jsonResponse({ error: 'Indica tu nombre y tu email.' }, 400);
  if (!emailValido(email)) return jsonResponse({ error: 'El email no es válido.' }, 400);
  if (!telefono) return jsonResponse({ error: 'Escribe un móvil válido: ahí te enviamos las entradas por WhatsApp.' }, 400);
  if (nombre.length > 120) return jsonResponse({ error: 'El nombre es demasiado largo.' }, 400);

  const pedidas = new Map();
  for (const item of Array.isArray(payload.items) ? payload.items : []) {
    const id = parseId(item?.tipo_id);
    const cantidad = Number(item?.cantidad);
    if (!id || !Number.isInteger(cantidad) || cantidad < 0) return jsonResponse({ error: 'Cantidad no válida.' }, 400);
    if (cantidad > 0) pedidas.set(id, (pedidas.get(id) || 0) + cantidad);
  }
  const totalEntradas = [...pedidas.values()].reduce((a, b) => a + b, 0);
  if (totalEntradas === 0) return jsonResponse({ error: 'Elige al menos una entrada.' }, 400);
  if (totalEntradas > MAX_POR_PEDIDO) {
    return jsonResponse({ error: `Máximo ${MAX_POR_PEDIDO} entradas por compra.` }, 400);
  }

  const tipos = await tiposActivos(env);
  const porId = new Map(tipos.map((t) => [t.id, t]));
  const ocupadas = await ocupadasPorTipo(env);

  const lineas = [];
  for (const [id, cantidad] of pedidas) {
    const t = porId.get(id);
    if (!t) return jsonResponse({ error: 'Uno de los tipos de entrada ya no está a la venta. Recarga la página.' }, 400);
    if (t.stock != null && (ocupadas.get(id) || 0) + cantidad > t.stock) {
      const quedan = Math.max(0, t.stock - (ocupadas.get(id) || 0));
      return jsonResponse({ error: quedan ? `Solo quedan ${quedan} de «${t.nombre}».` : `«${t.nombre}» está agotada.` }, 400);
    }
    lineas.push({ tipo: t, cantidad });
  }
  const total = lineas.reduce((s, l) => s + l.tipo.precio_cents * l.cantidad, 0);
  if (total <= 0) return jsonResponse({ error: 'El pedido no tiene importe.' }, 400);

  const codigo = codigoAleatorio(20);
  const pedido = await env.DB.prepare(
    'INSERT INTO entradas_pedidos (codigo, nombre, email, telefono, total_cents) VALUES (?, ?, ?, ?, ?) RETURNING id'
  ).bind(codigo, nombre, email, telefono, total).first();
  await env.DB.batch(lineas.map((l) => env.DB.prepare(
    'INSERT INTO entradas_lineas (pedido_id, tipo_id, nombre, precio_cents, cantidad) VALUES (?, ?, ?, ?, ?)'
  ).bind(pedido.id, l.tipo.id, l.tipo.nombre, l.tipo.precio_cents, l.cantidad)));

  const origen = origenDe(request);
  if (pagoSimulado(env)) return jsonResponse({ url: `${origen}/pago-simulado/${codigo}` });

  let sesion;
  try {
    sesion = await crearSesionPago(env, {
      mode: 'payment',
      locale: 'es',
      customer_email: email,
      client_reference_id: codigo,
      success_url: `${origen}/entradas/${codigo}`,
      cancel_url: `${origen}/entradas.html?cancelado=1`,
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      metadata: { pedido: codigo },
      payment_intent_data: { metadata: { pedido: codigo }, description: 'Entradas Turia Cup' },
      line_items: lineas.map((l) => ({
        quantity: l.cantidad,
        price_data: {
          currency: 'eur',
          unit_amount: l.tipo.precio_cents,
          product_data: { name: `Turia Cup — ${l.tipo.nombre}` },
        },
      })),
    });
  } catch {
    await env.DB.prepare("UPDATE entradas_pedidos SET estado = 'caducado' WHERE id = ?").bind(pedido.id).run();
    return jsonResponse({ error: 'No se ha podido iniciar el pago. Inténtalo de nuevo en unos minutos.' }, 502);
  }

  await env.DB.prepare('UPDATE entradas_pedidos SET stripe_session_id = ? WHERE id = ?')
    .bind(sesion.id, pedido.id).run();
  return jsonResponse({ url: sesion.url });
}

/** Lo que ve el comprador en /entradas/<codigo>. Si aún no consta el pago, se lo pregunta a Stripe. */
export async function handleGetPedidoPublico(request, env, codigo) {
  if (!/^[A-Z0-9]{20}$/.test(codigo || '')) return jsonResponse({ error: 'Pedido no encontrado.' }, 404);
  let pedido = await getPedidoPorCodigo(env, codigo);
  if (!pedido) return jsonResponse({ error: 'Pedido no encontrado.' }, 404);

  if (pedido.estado === 'pendiente' && pedido.stripe_session_id && stripeConfigurado(env)) {
    try {
      const sesion = await leerSesionPago(env, pedido.stripe_session_id);
      if (sesion.payment_status === 'paid') {
        await confirmarPedido(env, pedido, { paymentIntent: sesion.payment_intent, origen: origenDe(request) });
        pedido = await getPedidoPorCodigo(env, codigo);
      }
    } catch {
      // seguimos con lo que haya; la página volverá a preguntar
    }
  }

  const entradas = pedido.estado === 'pagado' || pedido.estado === 'reembolsado'
    ? await getEntradasDePedido(env, pedido.id) : [];
  return jsonResponse({
    estado: pedido.estado,
    metodo: pedido.metodo,
    nombre: pedido.nombre,
    email: pedido.email,
    telefono: pedido.whatsapp_enviado_at ? pedido.telefono : null,
    total_cents: pedido.total_cents,
    referencia: pedido.codigo.slice(0, 6),
    lineas: await getLineas(env, pedido.id),
    entradas: await Promise.all(entradas.map(async (e) => ({
      numero: e.numero, rifa: e.rifa, tipo: e.tipo_nombre, anulada: Boolean(e.anulada), usada: e.accesos > 0,
      enlace: await tokenEntrada(env, e.numero),
    }))),
  });
}

function respuestaPdf(bytes, nombre) {
  return new Response(bytes, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${nombre}"`,
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
}

/** /entradas/<codigo>.pdf: todas las entradas del pedido (es lo que va adjunto en el WhatsApp). */
export async function handlePdfPedido(request, env, codigo) {
  if (!/^[A-Z0-9]{20}$/.test(codigo || '')) return new Response('No encontrado', { status: 404 });
  const pedido = await getPedidoPorCodigo(env, codigo);
  if (!pedido || (pedido.estado !== 'pagado' && pedido.estado !== 'reembolsado')) return new Response('No encontrado', { status: 404 });
  const entradas = await entradasParaPdf(env, pedido.id);
  return respuestaPdf(pdfEntradas(entradas, { comprador: pedido.nombre }), 'Turia-Cup-entradas.pdf');
}

async function entradaPorToken(env, token) {
  const numero = await leerTokenEntrada(env, token);
  if (!numero) return null;
  await ensureEntradasTables(env);
  return env.DB.prepare(
    `SELECT e.numero, e.rifa, e.tipo_nombre AS tipo, e.anulada, e.pedido_id, p.nombre, p.estado,
            (SELECT COUNT(*) FROM entradas x WHERE x.pedido_id = e.pedido_id AND x.id <= e.id) AS posicion,
            (SELECT COUNT(*) FROM entradas x WHERE x.pedido_id = e.pedido_id) AS total
     FROM entradas e JOIN entradas_pedidos p ON p.id = e.pedido_id WHERE e.numero = ?`
  ).bind(numero).first();
}

/** /api/entradas/entrada/<token>: una sola entrada (la que se reenvía a otra persona). */
export async function handleGetEntradaSuelta(request, env, token) {
  const e = await entradaPorToken(env, token);
  if (!e) return jsonResponse({ error: 'Entrada no encontrada.' }, 404);
  return jsonResponse({
    numero: e.numero, rifa: e.rifa, tipo: e.tipo, anulada: Boolean(e.anulada) || e.estado !== 'pagado',
    nombre: e.nombre, posicion: e.posicion, total: e.total, enlace: token,
  });
}

/** /e/<token>.pdf: el PDF de una sola entrada. */
export async function handlePdfEntradaSuelta(request, env, token) {
  const e = await entradaPorToken(env, token);
  if (!e) return new Response('No encontrado', { status: 404 });
  const anulada = Boolean(e.anulada) || e.estado !== 'pagado';
  return respuestaPdf(pdfEntradas([{ ...e, anulada }], { comprador: e.nombre, desde: e.posicion - 1, total: e.total }),
    `Turia-Cup-entrada-${e.posicion}.pdf`);
}

/**
 * «¿No te han llegado tus entradas?»: se reenvían al email indicado sus pedidos pagados. La respuesta es siempre
 * la misma, haya pedidos o no, para no desvelar qué emails han comprado. Como mucho un reenvío cada 2 minutos.
 */
export async function handleRecuperarEntradas(request, env) {
  // Vale el email o el móvil de la compra; se reenvía por los dos canales.
  const payload = await readJson(request);
  const dato = clean(payload?.dato ?? payload?.email);
  const email = dato.includes('@') ? dato.toLowerCase() : null;
  const telefono = email ? null : normalizarTelefono(dato);
  if (email ? !emailValido(email) : !telefono) return jsonResponse({ error: 'Escribe el email o el móvil de la compra.' }, 400);
  if (clean(payload?.website)) return jsonResponse({ ok: true });

  await ensureEntradasTables(env);
  const { results } = await env.DB.prepare(
    `SELECT * FROM entradas_pedidos WHERE ${email ? 'email' : 'telefono'} = ? AND estado = 'pagado'
       AND (email_enviado_at IS NULL OR email_enviado_at < datetime('now', '-2 minutes'))
       AND (whatsapp_enviado_at IS NULL OR whatsapp_enviado_at < datetime('now', '-2 minutes'))
     ORDER BY id DESC LIMIT 5`
  ).bind(email || telefono).all();
  for (const pedido of results) await enviarEntradas(env, pedido, origenDe(request));
  return jsonResponse({ ok: true });
}

/** Avisos que manda Stripe (pago completado, sesión caducada, reembolso). */
export async function handleStripeWebhook(request, env) {
  const cuerpo = await request.text();
  const evento = await verificarWebhook(env, cuerpo, request.headers.get('Stripe-Signature'));
  if (!evento) return jsonResponse({ error: 'Firma no válida.' }, 400);

  await ensureEntradasTables(env);
  const obj = evento.data?.object || {};

  if (evento.type === 'checkout.session.completed' || evento.type === 'checkout.session.async_payment_succeeded') {
    if (obj.payment_status === 'paid') {
      const pedido = await getPedidoPorCodigo(env, obj.client_reference_id || obj.metadata?.pedido || '');
      if (pedido) await confirmarPedido(env, pedido, { paymentIntent: obj.payment_intent, origen: origenDe(request) });
    }
  } else if (evento.type === 'checkout.session.expired') {
    await env.DB.prepare("UPDATE entradas_pedidos SET estado = 'caducado' WHERE stripe_session_id = ? AND estado = 'pendiente'")
      .bind(obj.id).run();
  } else if (evento.type === 'charge.refunded') {
    if (obj.refunded && obj.payment_intent) await anularPedidoPorPaymentIntent(env, obj.payment_intent);
  }

  return jsonResponse({ recibido: true });
}

// --- Admin ---

function leerTipo(payload) {
  const nombre = clean(payload.nombre);
  const descripcion = clean(payload.descripcion);
  const precio = Number(String(payload.precio ?? '').replace(',', '.'));
  const stockRaw = payload.stock;
  const stock = stockRaw === '' || stockRaw == null ? null : Number(stockRaw);

  if (!nombre) return { error: 'El nombre es obligatorio.' };
  for (const [campo, max] of Object.entries(TIPO_MAX_LEN)) {
    if ({ nombre, descripcion }[campo].length > max) return { error: `El campo ${campo} es demasiado largo.` };
  }
  if (!Number.isFinite(precio) || precio < 0.5 || precio > 1000) {
    return { error: 'El precio tiene que estar entre 0,50 € y 1.000 €.' };
  }
  if (stock !== null && (!Number.isInteger(stock) || stock < 0)) return { error: 'El límite tiene que ser un número entero.' };

  return {
    tipo: {
      nombre,
      descripcion: descripcion || null,
      precio_cents: Math.round(precio * 100),
      stock,
      activo: payload.activo === false ? 0 : 1,
      orden: Number.isInteger(Number(payload.orden)) ? Number(payload.orden) : 0,
    },
  };
}

export async function handleAdminResumenEntradas(request, env) {
  await ensureEntradasTables(env);

  const { results: tipos } = await env.DB.prepare(
    `SELECT t.*,
       COALESCE((SELECT SUM(l.cantidad) FROM entradas_lineas l JOIN entradas_pedidos p ON p.id = l.pedido_id
                 WHERE l.tipo_id = t.id AND p.estado = 'pagado'), 0) AS vendidas,
       COALESCE((SELECT SUM(l.cantidad * l.precio_cents) FROM entradas_lineas l JOIN entradas_pedidos p ON p.id = l.pedido_id
                 WHERE l.tipo_id = t.id AND p.estado = 'pagado'), 0) AS ingresos_cents
     FROM entradas_tipos t ORDER BY t.orden, t.id`
  ).all();

  const totales = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM entradas_pedidos WHERE estado = 'pagado' AND metodo <> 'invitacion') AS pedidos,
       (SELECT COALESCE(SUM(total_cents), 0) FROM entradas_pedidos WHERE estado = 'pagado') AS ingresos_cents,
       (SELECT COALESCE(SUM(total_cents), 0) FROM entradas_pedidos WHERE estado = 'pagado' AND metodo = 'stripe') AS web_cents,
       (SELECT COALESCE(SUM(total_cents), 0) FROM entradas_pedidos WHERE estado = 'pagado' AND metodo IN ('efectivo', 'tarjeta')) AS puerta_cents,
       (SELECT COUNT(*) FROM entradas e JOIN entradas_pedidos p ON p.id = e.pedido_id
         WHERE e.anulada = 0 AND p.metodo <> 'invitacion') AS entradas,
       (SELECT COUNT(*) FROM entradas e JOIN entradas_pedidos p ON p.id = e.pedido_id
         WHERE e.anulada = 0 AND p.metodo = 'invitacion') AS invitaciones,
       (SELECT COUNT(*) FROM entradas_pedidos WHERE estado = 'reembolsado') AS reembolsados`
  ).first();

  const puerta = await getAjustesPuerta(env);
  const ocupacion = await leerAforo(env, puerta.instalaciones);
  totales.accesos_hoy = ocupacion.reduce((n, o) => n + o.entradas_hoy, 0);
  return jsonResponse({
    venta_abierta: await ventaEntradasAbierta(env),
    stripe_configurado: stripeConfigurado(env),
    stripe_pruebas: stripeEnPruebas(env),
    webhook_configurado: Boolean(env.STRIPE_WEBHOOK_SECRET),
    email_configurado: Boolean(env.RESEND_API_KEY && env.FROM_EMAIL),
    whatsapp_configurado: whatsappConfigurado(env),
    puerta_configurada: Boolean(env.PUERTA_PASSWORD),
    tipos,
    totales,
    minutos: puerta.minutos,
    instalaciones: puerta.instalaciones,
    ocupacion,
  });
}

/** Solo «Ahora mismo» (gente dentro): lo que el panel refresca cada minuto. Lee 3 filas. */
export async function handleAdminAhora(request, env) {
  await ensureEntradasTables(env);
  const puerta = await getAjustesPuerta(env);
  return jsonResponse({ ocupacion: await leerAforo(env, puerta.instalaciones) });
}

export async function handleAdminVentaEntradas(request, env) {
  const payload = await readJson(request);
  if (!payload || typeof payload.abierta !== 'boolean') return jsonResponse({ error: 'Solicitud inválida.' }, 400);
  if (payload.abierta && !stripeConfigurado(env)) {
    return jsonResponse({ error: 'Falta configurar la clave de Stripe (STRIPE_SECRET_KEY) antes de abrir la venta.' }, 400);
  }
  await setVentaEntradas(env, payload.abierta);
  return jsonResponse({ ok: true, venta_abierta: await ventaEntradasAbierta(env) });
}

/** Tiempo mínimo entre entradas y horas de cierre de cada instalación. */
export async function handleAdminAjustesPuerta(request, env) {
  const payload = await readJson(request);
  if (!payload) return jsonResponse({ error: 'Solicitud inválida.' }, 400);
  const actual = await getAjustesPuerta(env);
  const cambios = {};

  if (payload.minutos !== undefined) {
    const m = Number(payload.minutos);
    if (!Number.isInteger(m) || m < 0 || m > 600) return jsonResponse({ error: 'Los minutos tienen que ser un número entre 0 y 600.' }, 400);
    cambios.minutos = m;
  }
  if (payload.cierres && typeof payload.cierres === 'object') {
    const instalaciones = actual.instalaciones.map((i) => {
      const c = payload.cierres[i.id];
      return c === undefined ? i : { ...i, cierre: clean(c) };
    });
    for (const i of instalaciones) {
      if (i.cierre && !/^([01]\d|2[0-3]):[0-5]\d$/.test(i.cierre)) {
        return jsonResponse({ error: `La hora de cierre de «${i.nombre}» no es válida (usa HH:MM, por ejemplo 21:00).` }, 400);
      }
    }
    cambios.instalaciones = instalaciones;
  }
  await setAjustesPuerta(env, cambios);
  return jsonResponse({ ok: true, ...(await getAjustesPuerta(env)) });
}

export async function handleAdminCrearTipo(request, env) {
  const payload = await readJson(request);
  if (!payload) return jsonResponse({ error: 'Solicitud inválida.' }, 400);
  const { tipo, error } = leerTipo(payload);
  if (error) return jsonResponse({ error }, 400);

  await ensureEntradasTables(env);
  const row = await env.DB.prepare(
    `INSERT INTO entradas_tipos (nombre, descripcion, precio_cents, stock, activo, orden)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`
  ).bind(tipo.nombre, tipo.descripcion, tipo.precio_cents, tipo.stock, tipo.activo, tipo.orden).first();
  return jsonResponse({ ok: true, id: row.id }, 201);
}

export async function handleAdminActualizarTipo(request, env, idRaw) {
  const id = parseId(idRaw);
  if (!id) return jsonResponse({ error: 'Id inválido.' }, 400);
  const payload = await readJson(request);
  if (!payload) return jsonResponse({ error: 'Solicitud inválida.' }, 400);
  const { tipo, error } = leerTipo(payload);
  if (error) return jsonResponse({ error }, 400);

  await ensureEntradasTables(env);
  const res = await env.DB.prepare(
    'UPDATE entradas_tipos SET nombre = ?, descripcion = ?, precio_cents = ?, stock = ?, activo = ?, orden = ? WHERE id = ?'
  ).bind(tipo.nombre, tipo.descripcion, tipo.precio_cents, tipo.stock, tipo.activo, tipo.orden, id).run();
  if (!res.meta.changes) return jsonResponse({ error: 'Tipo de entrada no encontrado.' }, 404);
  return jsonResponse({ ok: true });
}

export async function handleAdminBorrarTipo(request, env, idRaw) {
  const id = parseId(idRaw);
  if (!id) return jsonResponse({ error: 'Id inválido.' }, 400);
  await ensureEntradasTables(env);
  const usado = await env.DB.prepare('SELECT 1 FROM entradas_lineas WHERE tipo_id = ? LIMIT 1').bind(id).first();
  if (usado) {
    return jsonResponse({ error: 'Ya se han pedido entradas de este tipo: no se puede borrar. Desactívalo para que deje de venderse.' }, 400);
  }
  await env.DB.prepare('DELETE FROM entradas_tipos WHERE id = ?').bind(id).run();
  return jsonResponse({ ok: true });
}

export async function handleAdminListPedidos(request, env) {
  await ensureEntradasTables(env);
  const q = clean(new URL(request.url).searchParams.get('q') || '');
  const filtro = q ? `%${q}%` : null;
  const soloDigitos = q.replace(/\D/g, '');
  const filtroNumero = soloDigitos.length >= 3 ? `%${soloDigitos}%` : '__nada__';
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.codigo, p.nombre, p.email, p.telefono, p.total_cents, p.estado, p.metodo, p.vendido_por,
            p.instalacion, p.nota, p.created_at, p.paid_at, p.email_enviado_at, p.whatsapp_enviado_at, p.whatsapp_error,
            (SELECT GROUP_CONCAT(l.cantidad || ' × ' || l.nombre, ', ') FROM entradas_lineas l WHERE l.pedido_id = p.id) AS detalle,
            (SELECT COUNT(*) FROM entradas e WHERE e.pedido_id = p.id) AS entradas,
            (SELECT COUNT(DISTINCT a.entrada_id) FROM entradas_accesos a JOIN entradas e ON e.id = a.entrada_id
             WHERE e.pedido_id = p.id AND a.tipo = 'entrada') AS usadas
     FROM entradas_pedidos p
     WHERE (? IS NULL AND p.estado <> 'caducado')
        OR (? IS NOT NULL AND (p.nombre LIKE ? OR p.email LIKE ? OR p.telefono LIKE ? OR p.codigo LIKE ?
            OR EXISTS (SELECT 1 FROM entradas e WHERE e.pedido_id = p.id AND e.numero LIKE ?)))
     ORDER BY p.id DESC LIMIT 300`
  ).bind(filtro, filtro, filtro, filtro, filtro, filtro, filtroNumero).all();
  return jsonResponse({ pedidos: results });
}

export async function handleAdminReenviarEmail(request, env, idRaw) {
  const id = parseId(idRaw);
  if (!id) return jsonResponse({ error: 'Id inválido.' }, 400);
  await ensureEntradasTables(env);
  const pedido = await env.DB.prepare('SELECT * FROM entradas_pedidos WHERE id = ?').bind(id).first();
  if (!pedido) return jsonResponse({ error: 'Pedido no encontrado.' }, 404);
  if (pedido.estado !== 'pagado') return jsonResponse({ error: 'Solo se reenvían pedidos pagados.' }, 400);
  const canal = new URL(request.url).searchParams.get('canal') === 'whatsapp' ? 'whatsapp' : 'email';
  if (canal === 'whatsapp') {
    if (!pedido.telefono) return jsonResponse({ error: 'Este pedido no tiene móvil.' }, 400);
    if (!whatsappConfigurado(env)) return jsonResponse({ error: 'WhatsApp no está configurado (faltan las claves de Twilio).' }, 400);
    const ok = await enviarWhatsappEntradas(env, pedido, origenDe(request));
    if (!ok) {
      const p = await env.DB.prepare('SELECT whatsapp_error FROM entradas_pedidos WHERE id = ?').bind(id).first();
      return jsonResponse({ error: `No se ha podido enviar el WhatsApp: ${p?.whatsapp_error || 'error desconocido'}` }, 502);
    }
    return jsonResponse({ ok: true });
  }
  if (!pedido.email) return jsonResponse({ error: 'Este pedido no tiene email.' }, 400);
  const ok = await enviarEmailEntradas(env, pedido, origenDe(request));
  if (!ok) return jsonResponse({ error: 'No se ha podido enviar el email. Revisa la configuración de Resend.' }, 502);
  return jsonResponse({ ok: true });
}

/** Invitaciones: entradas gratis (patrocinadores, árbitros, familias), con QR y sin pasar por el pago. */
export async function handleAdminInvitacion(request, env) {
  const payload = await readJson(request);
  if (!payload) return jsonResponse({ error: 'Solicitud inválida.' }, 400);
  const nombre = clean(payload.nombre);
  const email = clean(payload.email).toLowerCase();
  const nota = clean(payload.nota).slice(0, 120);
  const cantidad = Number(payload.cantidad);
  const telefono = clean(payload.telefono) ? normalizarTelefono(payload.telefono) : null;
  if (!nombre || nombre.length > 120) return jsonResponse({ error: 'Escribe para quién es la invitación.' }, 400);
  if (email && !emailValido(email)) return jsonResponse({ error: 'El email no es válido.' }, 400);
  if (clean(payload.telefono) && !telefono) return jsonResponse({ error: 'El móvil no es válido.' }, 400);
  if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > MAX_INVITACIONES) {
    return jsonResponse({ error: `La cantidad tiene que estar entre 1 y ${MAX_INVITACIONES}.` }, 400);
  }

  await ensureEntradasTables(env);
  const pedido = await crearPedidoDirecto(env, {
    nombre, email, telefono, nota, metodo: 'invitacion', vendidoPor: 'Admin',
    lineas: [{ tipo_id: 0, nombre: 'Invitación', precio_cents: 0, cantidad }],
  });
  const envio = await enviarEntradas(env, pedido, origenDe(request));
  return jsonResponse({ ok: true, codigo: pedido.codigo, enviado: envio.email, whatsapp: envio.whatsapp }, 201);
}

/** Sorteo de la rifa entre las entradas válidas que no han ganado ya. */
export async function handleAdminSorteo(request, env) {
  const payload = (await readJson(request)) || {};
  const premio = clean(payload.premio).slice(0, 120);
  await ensureEntradasTables(env);

  const condiciones = [
    "p.estado = 'pagado'", 'e.anulada = 0',
    'e.id NOT IN (SELECT entrada_id FROM rifa_sorteos)', // quien ya salió (aunque no viniera) no repite
  ];
  const binds = [];
  if (!payload.incluir_invitaciones) condiciones.push("p.metodo <> 'invitacion'");
  if (payload.solo_presentes_hoy) {
    condiciones.push("EXISTS (SELECT 1 FROM entradas_accesos a WHERE a.entrada_id = e.id AND a.tipo = 'entrada' AND a.dia = ?)");
    binds.push(diaMadrid());
  }
  const { results } = await env.DB.prepare(
    `SELECT e.id, e.rifa, e.numero, e.tipo_nombre, p.nombre, p.email, p.telefono
     FROM entradas e JOIN entradas_pedidos p ON p.id = e.pedido_id WHERE ${condiciones.join(' AND ')}`
  ).bind(...binds).all();
  if (!results.length) return jsonResponse({ error: 'No hay entradas que cumplan las condiciones del sorteo.' }, 400);

  const azar = new Uint32Array(1);
  crypto.getRandomValues(azar);
  const ganadora = results[azar[0] % results.length];
  await env.DB.prepare('INSERT INTO rifa_sorteos (entrada_id, rifa, premio) VALUES (?, ?, ?)')
    .bind(ganadora.id, ganadora.rifa, premio || null).run();
  return jsonResponse({ ok: true, participantes: results.length, ganadora: { ...ganadora, numero: numeroBonito(ganadora.numero) } });
}

export async function handleAdminListSorteos(request, env) {
  await ensureEntradasTables(env);
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.rifa, s.premio, s.anulado, s.created_at, p.nombre, p.email, p.telefono
     FROM rifa_sorteos s JOIN entradas e ON e.id = s.entrada_id JOIN entradas_pedidos p ON p.id = e.pedido_id
     ORDER BY s.id DESC LIMIT 100`
  ).all();
  return jsonResponse({ sorteos: results });
}

export async function handleAdminAnularSorteo(request, env, idRaw) {
  const id = parseId(idRaw);
  if (!id) return jsonResponse({ error: 'Id inválido.' }, 400);
  await ensureEntradasTables(env);
  await env.DB.prepare('UPDATE rifa_sorteos SET anulado = 1 WHERE id = ?').bind(id).run();
  return jsonResponse({ ok: true });
}

/**
 * Informe del día: cuadre de caja de la venta en puerta (por instalación y persona) y entradas por hora.
 * `?dia=AAAA-MM-DD` (hoy si no se indica).
 */
export async function handleAdminInforme(request, env) {
  await ensureEntradasTables(env);
  const diaPedido = clean(new URL(request.url).searchParams.get('dia') || '');
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(diaPedido) ? diaPedido : diaMadrid();

  // Ventas en puerta: se agrupan en JS por el día de Valencia (paid_at está en UTC).
  const { results: ventas } = await env.DB.prepare(
    `SELECT p.metodo, p.vendido_por, p.instalacion, p.total_cents, p.paid_at,
            (SELECT SUM(cantidad) FROM entradas_lineas l WHERE l.pedido_id = p.id) AS cantidad
     FROM entradas_pedidos p
     WHERE p.estado = 'pagado' AND p.metodo IN ('efectivo', 'tarjeta')
       AND p.paid_at BETWEEN datetime(?, '-1 day') AND datetime(?, '+2 days')`
  ).bind(dia, dia).all();
  const caja = {};
  for (const v of ventas) {
    if (diaMadrid(desdeSql(v.paid_at)) !== dia) continue;
    const clave = `${v.instalacion || '-'}|${v.vendido_por || '-'}|${v.metodo}`;
    caja[clave] = caja[clave] || { instalacion: v.instalacion, vendido_por: v.vendido_por, metodo: v.metodo, entradas: 0, cents: 0 };
    caja[clave].entradas += v.cantidad || 0;
    caja[clave].cents += v.total_cents;
  }

  const { results: accesos } = await env.DB.prepare(
    "SELECT instalacion, momento FROM entradas_accesos WHERE dia = ? AND tipo = 'entrada'"
  ).bind(dia).all();
  const porHora = {};
  for (const a of accesos) {
    const h = Number(desdeSql(a.momento).toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', hour12: false }));
    const inst = a.instalacion || '-';
    porHora[inst] = porHora[inst] || Array(24).fill(0);
    porHora[inst][h % 24] += 1;
  }

  const { results: dias } = await env.DB.prepare(
    'SELECT DISTINCT dia FROM entradas_accesos ORDER BY dia DESC LIMIT 30'
  ).all();
  return jsonResponse({ dia, caja: Object.values(caja), por_hora: porHora, dias: dias.map((d) => d.dia) });
}

// --- Pago simulado (solo en la copia de pruebas) ---

export async function handlePagoSimulado(request, env, codigo) {
  if (!pagoSimulado(env)) return new Response('Not found', { status: 404 });
  const pedido = await getPedidoPorCodigo(env, codigo || '');
  if (!pedido) return new Response('Pedido no encontrado', { status: 404 });

  if (request.method === 'POST') {
    if (pedido.estado === 'pendiente') {
      await confirmarPedido(env, pedido, { paymentIntent: `simulado_${pedido.codigo}`, origen: origenDe(request) });
    }
    return Response.redirect(`${origenDe(request)}/entradas/${pedido.codigo}`, 303);
  }

  const lineas = await getLineas(env, pedido.id);
  const euros = (c) => `${(c / 100).toFixed(2).replace('.', ',')} €`;
  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Pago simulado — Turia Cup</title>
<style>
body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f6f4f2;color:#241b12}
.w{max-width:440px;margin:0 auto;padding:20px}
.aviso{background:#fff3cd;border:1px solid #f0d48a;border-radius:10px;padding:12px;font-size:14px;margin-bottom:18px}
h1{font-size:16px;color:#6b6058;margin:0}.t{font-size:34px;font-weight:800;margin:4px 0 14px}
.l{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #e6ddd5}
button{width:100%;margin-top:22px;padding:16px;background:#ff7900;color:#fff;border:0;border-radius:10px;font-size:17px;font-weight:800;cursor:pointer}
a{display:block;text-align:center;margin-top:14px;color:#6b6058}
</style></head><body><div class="w">
<div class="aviso">🧪 <b>Pago simulado.</b> Esto es la copia de pruebas: no se cobra nada. En la web real aquí se abre la pasarela segura de Stripe.</div>
<h1>Turia Cup · ${escapeHtml(pedido.nombre)}</h1><div class="t">${euros(pedido.total_cents)}</div>
${lineas.map((l) => `<div class="l"><span>${escapeHtml(l.nombre)} × ${l.cantidad}</span><span>${euros(l.precio_cents * l.cantidad)}</span></div>`).join('')}
<form method="post"><button type="submit">Pagar ${euros(pedido.total_cents)} (simulado)</button></form>
<a href="/entradas.html?cancelado=1">Cancelar</a>
</div></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex' } });
}
