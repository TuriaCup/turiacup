// Control de acceso en la puerta: validar entradas y salidas, buscar, vender en la puerta y contar salidas.
// Vale la sesión de puerta (PUERTA_PASSWORD) o la de admin. Ver `sesionPuerta` en lib/auth.js.

import { jsonResponse, clean, parseId } from '../lib/http.js';
import { sesionPuerta } from '../lib/auth.js';
import { getAjustesPuerta } from '../lib/ajustes.js';
import {
  ensureEntradasTables, normalizarNumero, diaMadrid, momentoSql, desdeSql, crearPedidoDirecto,
  enviarEntradas, METODOS_PUERTA, numeroBonito, registrarAcceso, sumarSalidasSinQr, leerAforo, recalcularDia,
} from '../lib/entradas.js';
import { emailValido, tiposActivos } from './entradas.js';
import { normalizarTelefono } from '../lib/whatsapp.js';

const MAX_VENTA_PUERTA = 20;
const MAX_EVENTOS_SYNC = 500;

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function instalacionValida(ajustes, id) {
  return ajustes.instalaciones.find((i) => i.id === id) || null;
}

/** Envuelve un handler para que exija sesión de puerta (o admin) y le pase quién es. */
export function conPuerta(handler) {
  return async (request, env, ...resto) => {
    const sesion = await sesionPuerta(request, env);
    if (!sesion) return jsonResponse({ error: 'No autorizado.' }, 401);
    await ensureEntradasTables(env);
    return handler(request, env, sesion, ...resto);
  };
}

export async function handlePuertaMe(request, env) {
  const sesion = await sesionPuerta(request, env);
  if (!sesion) return jsonResponse({ authenticated: false });
  await ensureEntradasTables(env);
  const ajustes = await getAjustesPuerta(env);
  const tipos = (await tiposActivos(env)).map((t) => ({ id: t.id, nombre: t.nombre, precio_cents: t.precio_cents }));
  return jsonResponse({ authenticated: true, nombre: sesion.nombre, admin: sesion.admin, ...ajustes, tipos });
}

async function buscarEntrada(env, numero) {
  return env.DB.prepare(
    `SELECT e.id, e.numero, e.tipo_nombre, e.anulada, e.rifa, e.ultima_entrada, e.estado_dia, e.estado_inst,
            p.nombre AS comprador, p.estado, p.metodo
     FROM entradas e JOIN entradas_pedidos p ON p.id = e.pedido_id WHERE e.numero = ?`
  ).bind(numero).first();
}

/**
 * Valida una entrada en modo «entrada» o «salida».
 * - Entrada: vale si desde su última entrada (en cualquier instalación) ha pasado el tiempo mínimo.
 * - Salida: siempre se registra (es opcional; solo sirve para contar la gente que hay dentro).
 */
export const handleValidar = conPuerta(async (request, env, sesion) => {
  const payload = await readJson(request);
  const ajustes = await getAjustesPuerta(env);
  const modo = payload?.modo === 'salida' ? 'salida' : 'entrada';
  const instalacion = instalacionValida(ajustes, clean(payload?.instalacion));
  if (!instalacion) return jsonResponse({ error: 'Elige la instalación en la que estás.' }, 400);

  const leido = normalizarNumero(payload?.codigo);
  if (leido.error) return jsonResponse({ resultado: 'mal_escrito' });
  const entrada = await buscarEntrada(env, leido.numero);
  if (!entrada) return jsonResponse({ resultado: 'no_existe' });

  const info = {
    numero: numeroBonito(entrada.numero), tipo: entrada.tipo_nombre, comprador: entrada.comprador,
    invitacion: entrada.metodo === 'invitacion',
  };
  if (entrada.anulada || entrada.estado !== 'pagado') return jsonResponse({ resultado: 'anulada', entrada: info });

  const ahora = new Date();
  if (modo === 'entrada' && entrada.ultima_entrada) {
    const desde = desdeSql(entrada.ultima_entrada);
    const hasta = new Date(desde.getTime() + ajustes.minutos * 60000);
    if (hasta > ahora) {
      const ultima = await env.DB.prepare(
        "SELECT instalacion FROM entradas_accesos WHERE entrada_id = ? AND tipo = 'entrada' ORDER BY momento DESC, id DESC LIMIT 1"
      ).bind(entrada.id).first();
      const donde = ultima ? instalacionValida(ajustes, ultima.instalacion) : null;
      return jsonResponse({
        resultado: 'espera', entrada: info, ultima_entrada: desde.toISOString(), puede_desde: hasta.toISOString(),
        ultima_instalacion: donde ? donde.nombre : null,
      });
    }
  }

  const accesoId = await registrarAcceso(env, entrada, { tipo: modo, instalacion: instalacion.id, portero: sesion.nombre, fecha: ahora });
  return jsonResponse({
    resultado: modo === 'entrada' ? 'valida' : 'salida', entrada: info, acceso_id: accesoId,
    ocupacion: await leerAforo(env, ajustes.instalaciones, ahora),
  });
});

/** Deshacer un escaneo hecho por error (solo los de los últimos 15 minutos). */
export const handleDeshacer = conPuerta(async (request, env) => {
  const payload = await readJson(request);
  const id = parseId(payload?.acceso_id);
  if (!id) return jsonResponse({ error: 'Falta el escaneo que deshacer.' }, 400);
  const acceso = await env.DB.prepare(
    "DELETE FROM entradas_accesos WHERE id = ? AND created_at > datetime('now', '-15 minutes') RETURNING dia, entrada_id"
  ).bind(id).first();
  if (!acceso) return jsonResponse({ error: 'Ese escaneo ya no se puede deshacer.' }, 400);
  await recalcularDia(env, acceso.dia);
  return jsonResponse({ ok: true });
});

/**
 * Lista para el modo sin conexión: todas las entradas válidas con su última entrada. El móvil la guarda y, si se
 * cae internet, valida con ella y apunta los escaneos para subirlos después (`handleSincronizar`).
 */
export const handleListaOffline = conPuerta(async (request, env) => {
  // Con `?desde=` (la fecha de la lista que ya tiene el móvil) solo devuelve lo que ha cambiado desde entonces:
  // así refrescarla cada pocos minutos apenas lee filas de la base de datos.
  const ajustes = await getAjustesPuerta(env);
  const desdeTxt = clean(new URL(request.url).searchParams.get('desde') || '');
  const desde = desdeTxt && !Number.isNaN(Date.parse(desdeTxt)) ? momentoSql(new Date(Date.parse(desdeTxt) - 60000)) : null;
  const generada = new Date().toISOString();
  const { results } = await env.DB.prepare(
    `SELECT e.numero AS n, p.nombre AS c, e.tipo_nombre AS t, e.ultima_entrada AS u,
            CASE WHEN p.estado = 'pagado' AND e.anulada = 0 THEN 1 ELSE 0 END AS v
     FROM entradas e JOIN entradas_pedidos p ON p.id = e.pedido_id
     WHERE ${desde ? 'e.actualizada_at >= ?' : "p.estado = 'pagado' AND e.anulada = 0"}`
  ).bind(...(desde ? [desde] : [])).all();
  return jsonResponse({
    generada,
    parcial: Boolean(desde),
    minutos: ajustes.minutos,
    entradas: results.map((r) => ({ n: r.n, c: r.c, t: r.t, u: r.u ? desdeSql(r.u).getTime() : null, v: r.v === 1 })),
  });
});

/** Sube los escaneos hechos sin conexión. Cada uno lleva un `uid` para que reintentar no los duplique. */
export const handleSincronizar = conPuerta(async (request, env, sesion) => {
  const payload = await readJson(request);
  const eventos = Array.isArray(payload?.eventos) ? payload.eventos.slice(0, MAX_EVENTOS_SYNC) : [];
  const ajustes = await getAjustesPuerta(env);
  const ahora = Date.now();
  let guardados = 0;
  const sentencias = [];
  const aceptados = [];

  for (const ev of eventos) {
    const uid = clean(ev?.uid).slice(0, 60);
    const leido = ev?.anonima ? {} : normalizarNumero(ev?.codigo);
    const inst = instalacionValida(ajustes, clean(ev?.instalacion));
    const t = Number(ev?.t);
    if (!uid || leido.error || !inst || !Number.isFinite(t) || t > ahora + 60000 || t < ahora - 3 * 86400000) continue;
    const fecha = new Date(t);
    if (ev.anonima) {
      const n = Math.max(-20, Math.min(20, Math.trunc(Number(ev.n) || 0)));
      if (!n) continue;
      sentencias.push(env.DB.prepare(
        'INSERT OR IGNORE INTO entradas_salidas_anonimas (instalacion, n, portero, dia, momento, uid) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(inst.id, n, sesion.nombre, diaMadrid(fecha), momentoSql(fecha), uid));
    } else {
      sentencias.push(env.DB.prepare(
        `INSERT OR IGNORE INTO entradas_accesos (entrada_id, tipo, instalacion, portero, dia, momento, uid, offline)
         SELECT e.id, ?, ?, ?, ?, ?, ?, 1 FROM entradas e WHERE e.numero = ?`
      ).bind(ev.modo === 'salida' ? 'salida' : 'entrada', inst.id, sesion.nombre, diaMadrid(fecha), momentoSql(fecha),
        uid, leido.numero));
    }
    aceptados.push(uid);
  }
  for (let i = 0; i < sentencias.length; i += 50) {
    const res = await env.DB.batch(sentencias.slice(i, i + 50));
    guardados += res.reduce((s, r) => s + (r.meta?.changes || 0), 0);
  }
  if (guardados) {
    const dias = new Set(eventos.map((ev) => Number(ev?.t)).filter(Number.isFinite).map((t) => diaMadrid(new Date(t))));
    for (const dia of dias) await recalcularDia(env, dia);
  }
  return jsonResponse({ ok: true, recibidos: aceptados, guardados });
});

/** Buscar por nombre, email, teléfono o número de entrada, para quien no encuentra su entrada. */
export const handleBuscar = conPuerta(async (request, env) => {
  const q = clean(new URL(request.url).searchParams.get('q') || '');
  if (q.length < 3) return jsonResponse({ error: 'Escribe al menos 3 letras o números.' }, 400);
  const filtro = `%${q}%`;
  const digitos = q.replace(/\D/g, '');
  const filtroNumero = digitos.length >= 3 ? `%${digitos}%` : '__nada__';
  const { results } = await env.DB.prepare(
    `SELECT e.numero, e.tipo_nombre, e.anulada, p.nombre, p.email, p.telefono, p.estado,
            (SELECT a.tipo || '|' || a.momento || '|' || COALESCE(a.instalacion, '') FROM entradas_accesos a
             WHERE a.entrada_id = e.id ORDER BY a.momento DESC, a.id DESC LIMIT 1) AS ultimo
     FROM entradas e JOIN entradas_pedidos p ON p.id = e.pedido_id
     WHERE p.estado IN ('pagado', 'reembolsado')
       AND (p.nombre LIKE ? OR p.email LIKE ? OR p.telefono LIKE ? OR e.numero LIKE ?)
     ORDER BY p.id DESC, e.id LIMIT 40`
  ).bind(filtro, filtro, filtro, filtroNumero).all();
  return jsonResponse({
    resultados: results.map((r) => {
      const [tipo, momento, instalacion] = (r.ultimo || '').split('|');
      return {
        numero: r.numero, numero_bonito: numeroBonito(r.numero), tipo: r.tipo_nombre, nombre: r.nombre,
        email: r.email, telefono: r.telefono, valida: r.estado === 'pagado' && !r.anulada,
        ultimo: r.ultimo ? { tipo, momento: desdeSql(momento).toISOString(), instalacion } : null,
      };
    }),
  });
});

/**
 * Venta en la puerta (efectivo o datáfono propio): crea el pedido ya pagado y manda las entradas por email.
 * NO las marca como usadas: el comprador tiene que enseñar el QR que le ha llegado, como cualquier otra entrada.
 */
export const handleVentaPuerta = conPuerta(async (request, env, sesion) => {
  const payload = await readJson(request);
  if (!payload) return jsonResponse({ error: 'Solicitud inválida.' }, 400);
  const ajustes = await getAjustesPuerta(env);
  const instalacion = instalacionValida(ajustes, clean(payload.instalacion));
  if (!instalacion) return jsonResponse({ error: 'Elige la instalación en la que estás.' }, 400);

  const email = clean(payload.email).toLowerCase();
  const nombre = clean(payload.nombre) || email.split('@')[0];
  const telefono = clean(payload.telefono) ? normalizarTelefono(payload.telefono) : null;
  const metodo = METODOS_PUERTA.includes(payload.metodo) ? payload.metodo : null;
  if (!emailValido(email)) return jsonResponse({ error: 'El email no es válido. Las entradas se envían ahí.' }, 400);
  if (!metodo) return jsonResponse({ error: 'Indica si ha pagado en efectivo o con tarjeta.' }, 400);
  if (clean(payload.telefono) && !telefono) return jsonResponse({ error: 'El móvil no es válido.' }, 400);
  if (nombre.length > 120) return jsonResponse({ error: 'El nombre es demasiado largo.' }, 400);

  const tipos = await tiposActivos(env);
  const lineas = [];
  for (const item of Array.isArray(payload.items) ? payload.items : []) {
    const t = tipos.find((x) => x.id === Number(item?.tipo_id));
    const cantidad = Number(item?.cantidad);
    if (!t || !Number.isInteger(cantidad) || cantidad < 0) return jsonResponse({ error: 'Cantidad no válida.' }, 400);
    if (cantidad) lineas.push({ tipo_id: t.id, nombre: t.nombre, precio_cents: t.precio_cents, cantidad });
  }
  const total = lineas.reduce((s, l) => s + l.cantidad, 0);
  if (!total) return jsonResponse({ error: 'Elige cuántas entradas.' }, 400);
  if (total > MAX_VENTA_PUERTA) return jsonResponse({ error: `Máximo ${MAX_VENTA_PUERTA} entradas por venta.` }, 400);

  const pedido = await crearPedidoDirecto(env, {
    nombre, email, telefono, lineas, metodo, vendidoPor: sesion.nombre, instalacion: instalacion.id,
  });
  const envio = await enviarEntradas(env, pedido, new URL(request.url).origin);
  return jsonResponse({
    ok: true, pedido_id: pedido.id, email, telefono, total_cents: pedido.total_cents, entradas: total,
    enviado: envio.email, whatsapp: envio.whatsapp,
  }, 201);
});

/** Corregir el email de una venta en puerta (una errata) y reenviar. Solo ventas en puerta de las últimas 12 h. */
export const handleCorregirEmailVenta = conPuerta(async (request, env, sesion, idRaw) => {
  // Corregir el email y/o el móvil de una venta en puerta (una errata) y reenviar por los dos canales.
  const id = parseId(idRaw);
  const payload = await readJson(request);
  const email = clean(payload?.email).toLowerCase();
  const telefono = clean(payload?.telefono) ? normalizarTelefono(payload.telefono) : null;
  if (!id) return jsonResponse({ error: 'Id inválido.' }, 400);
  if (!emailValido(email)) return jsonResponse({ error: 'El email no es válido.' }, 400);
  if (clean(payload?.telefono) && !telefono) return jsonResponse({ error: 'El móvil no es válido.' }, 400);
  const pedido = await env.DB.prepare(
    `SELECT * FROM entradas_pedidos WHERE id = ? AND metodo IN ('efectivo', 'tarjeta') AND estado = 'pagado'
       AND created_at > datetime('now', '-12 hours')`
  ).bind(id).first();
  if (!pedido) return jsonResponse({ error: 'Esa venta ya no se puede corregir desde la puerta. Hazlo desde el panel.' }, 404);
  await env.DB.prepare('UPDATE entradas_pedidos SET email = ?, telefono = ? WHERE id = ?').bind(email, telefono, id).run();
  const envio = await enviarEntradas(env, { ...pedido, email, telefono }, new URL(request.url).origin);
  return jsonResponse({ ok: true, email, telefono, enviado: envio.email, whatsapp: envio.whatsapp });
});

/** Contador de salidas sin escanear: +1 por persona que sale (o −1 para corregir). */
export const handleSalidaAnonima = conPuerta(async (request, env, sesion) => {
  const payload = await readJson(request);
  const ajustes = await getAjustesPuerta(env);
  const instalacion = instalacionValida(ajustes, clean(payload?.instalacion));
  const n = Math.trunc(Number(payload?.n));
  if (!instalacion) return jsonResponse({ error: 'Elige la instalación en la que estás.' }, 400);
  if (!n || n < -20 || n > 20) return jsonResponse({ error: 'Número no válido.' }, 400);
  const ahora = new Date();
  await env.DB.prepare(
    'INSERT INTO entradas_salidas_anonimas (instalacion, n, portero, dia, momento) VALUES (?, ?, ?, ?, ?)'
  ).bind(instalacion.id, n, sesion.nombre, diaMadrid(ahora), momentoSql(ahora)).run();
  await sumarSalidasSinQr(env, instalacion.id, n, ahora);
  return jsonResponse({ ok: true, ocupacion: await leerAforo(env, ajustes.instalaciones, ahora) });
});

export const handleOcupacion = conPuerta(async (request, env) => {
  const ajustes = await getAjustesPuerta(env);
  return jsonResponse({ minutos: ajustes.minutos, ocupacion: await leerAforo(env, ajustes.instalaciones) });
});
