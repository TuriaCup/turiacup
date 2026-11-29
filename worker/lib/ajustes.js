import { isAdminRequest } from './auth.js';

const KEY_TORNEO_PUBLICO = 'torneo_publico';
const KEY_SUBIDAS_ABIERTAS = 'subidas_abiertas';
const KEY_VENTA_ENTRADAS = 'venta_entradas';

const CREATE_SETTINGS_TABLE = `CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`;

async function ensureSettingsTable(env) {
  await env.DB.prepare(CREATE_SETTINGS_TABLE).run();
}

/** ¿Está el torneo publicado? Si la tabla no existe todavía, se asume que no. */
export async function isTorneoPublico(env) {
  try {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
      .bind(KEY_TORNEO_PUBLICO).first();
    return row ? row.value === '1' : false;
  } catch {
    return false;
  }
}

async function guardarAjuste(env, key, valor) {
  await ensureSettingsTable(env);
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(key, valor ? '1' : '0').run();
}

export async function setTorneoPublico(env, publico) {
  await guardarAjuste(env, KEY_TORNEO_PUBLICO, publico);
}

/**
 * ¿Está abierto el plazo para que los clubes suban su plantilla?
 * A diferencia de la publicación, esto abre por defecto: cerrarlo es un acto deliberado.
 */
export async function subidasAbiertas(env) {
  try {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
      .bind(KEY_SUBIDAS_ABIERTAS).first();
    return row ? row.value === '1' : true;
  } catch {
    return true;
  }
}

export async function setSubidasAbiertas(env, abiertas) {
  await guardarAjuste(env, KEY_SUBIDAS_ABIERTAS, abiertas);
}

/** ¿Está abierta la venta de entradas? Falla en cerrado: sin ajuste guardado, no se vende. */
export async function ventaEntradasAbierta(env) {
  try {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
      .bind(KEY_VENTA_ENTRADAS).first();
    return row ? row.value === '1' : false;
  } catch {
    return false;
  }
}

export async function setVentaEntradas(env, abierta) {
  await guardarAjuste(env, KEY_VENTA_ENTRADAS, abierta);
}

/**
 * Estado de publicación para una petición pública.
 * `publicado`: el interruptor global. `visible`: si esta petición puede ver los datos
 * (porque el torneo está publicado o porque quien mira es el admin con sesión iniciada).
 */
export async function estadoPublicacion(request, env) {
  const publicado = await isTorneoPublico(env);
  if (publicado) return { publicado: true, visible: true };
  const admin = await isAdminRequest(request, env);
  return { publicado: false, visible: admin };
}

// --- Aviso de la organización (banner en la app) ---
// Se guarda en settings como JSON: { texto, tipo: 'info' | 'urgente', publicado_at }. Sin clave = sin aviso.
const KEY_AVISO = 'aviso';
export const AVISO_MAX = 280;
export const TIPOS_AVISO = ['info', 'urgente'];

export async function getAviso(env) {
  try {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY_AVISO).first();
    if (!row) return null;
    const aviso = JSON.parse(row.value);
    return aviso && aviso.texto ? aviso : null;
  } catch {
    return null; // tabla sin crear o valor corrupto: no se muestra nada
  }
}

/** Guarda el aviso; con `null` lo quita. */
export async function setAviso(env, aviso) {
  await ensureSettingsTable(env);
  if (!aviso) {
    await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(KEY_AVISO).run();
    return null;
  }
  const valor = { texto: aviso.texto, tipo: aviso.tipo, publicado_at: new Date().toISOString() };
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(KEY_AVISO, JSON.stringify(valor)).run();
  return valor;
}

// --- Ajustes de la puerta (venta de entradas) ---
// `puerta_minutos`: tiempo mínimo entre dos entradas de la misma entrada. `instalaciones`: JSON con
// [{ id, nombre, cierre: 'HH:MM' | '' }]; a la hora de cierre el contador de gente dentro vuelve a cero.

export const INSTALACIONES_POR_DEFECTO = [
  { id: 'beniferri', nombre: 'Campo Municipal de Beniferri', cierre: '' },
  { id: 'cracks', nombre: 'Instalaciones Cracks', cierre: '' },
  { id: 'camarena', nombre: 'Resort Mas Camarena', cierre: '' },
];
export const MINUTOS_POR_DEFECTO = 20;

async function leerTexto(env, key) {
  try {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
    return row ? row.value : null;
  } catch {
    return null;
  }
}

async function guardarTexto(env, key, valor) {
  await ensureSettingsTable(env);
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(key, valor).run();
}

export async function getAjustesPuerta(env) {
  const minutosTxt = await leerTexto(env, 'puerta_minutos');
  const minutos = minutosTxt === null ? MINUTOS_POR_DEFECTO : Number(minutosTxt);
  let instalaciones = INSTALACIONES_POR_DEFECTO;
  try {
    const guardadas = JSON.parse(await leerTexto(env, 'instalaciones'));
    if (Array.isArray(guardadas) && guardadas.length) instalaciones = guardadas;
  } catch {
    // sin ajuste: las de por defecto
  }
  return { minutos: Number.isFinite(minutos) && minutos >= 0 ? minutos : MINUTOS_POR_DEFECTO, instalaciones };
}

export async function setAjustesPuerta(env, { minutos, instalaciones }) {
  if (minutos !== undefined) await guardarTexto(env, 'puerta_minutos', String(minutos));
  if (instalaciones !== undefined) await guardarTexto(env, 'instalaciones', JSON.stringify(instalaciones));
}
