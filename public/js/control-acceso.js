// Escáner de la puerta. Sesión propia (contraseña de puerta + nombre) o la del admin.
// Lee el QR con la cámara (que se apaga sola para ahorrar batería) o el número de 9 cifras tecleado.
// Si se cae internet, valida con la lista guardada en el móvil y sube los escaneos al volver la conexión.

const $ = (id) => document.getElementById(id);
const video = $('video');
const lienzo = $('lienzo');
const ctx = lienzo.getContext('2d', { willReadFrequently: true });

const CAMARA_APAGAR_MS = 60 * 1000;      // sin leer nada en 1 minuto, la cámara se apaga
const TIMEOUT_MS = 5000;                  // más que esto sin respuesta = sin conexión
const REFRESCO_LISTA_MS = 5 * 60 * 1000;  // lista para el modo sin conexión
const REFRESCO_OCUPACION_MS = 60 * 1000;
const CLAVE = 'tc-puerta';

let conf = { minutos: 20, instalaciones: [], tipos: [] };
let modo = 'entrada';
let flujo = null;
let ocupado = false;
let ultimoLeido = '';
let ultimoLeidoEn = 0;
let temporizadorCamara = null;
let temporizadorResultado = null;
const MISMO_QR_MS = 10000;   // el mismo QR delante de la cámara no se vuelve a validar en 10 s
const HISTORIAL_MAX = 6;
let ultimoAcceso = null;   // { acceso_id } o { uid } (sin conexión), para «Deshacer»
let metodoVenta = 'efectivo';
let ventaPedidoId = null;
const cantidades = {};

// --- Memoria del móvil (instalación elegida, lista sin conexión, escaneos pendientes de subir) ---
function memLeer() {
  try { return JSON.parse(localStorage.getItem(CLAVE)) || {}; } catch { return {}; }
}
function memGuardar(parcial) {
  try { localStorage.setItem(CLAVE, JSON.stringify({ ...memLeer(), ...parcial })); } catch { /* sin memoria */ }
}
function pendientes() { return memLeer().cola || []; }

// --- Número de 9 cifras con dígito de control (igual que en el servidor) ---
function digitoControl(ocho) {
  let suma = 0;
  for (let i = 0; i < ocho.length; i++) {
    let d = Number(ocho[ocho.length - 1 - i]);
    if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; }
    suma += d;
  }
  return String((10 - (suma % 10)) % 10);
}
function normalizar(texto) {
  const n = String(texto || '').toUpperCase().replace(/^TC-/, '').replace(/\D/g, '');
  return n.length === 9 && digitoControl(n.slice(0, 8)) === n[8] ? n : null;
}
const bonito = (n) => `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
const hora = (d) => new Date(d).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const euros = (c) => `${(c / 100).toFixed(2).replace('.', ',')} €`;

async function pedir(url, opciones = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...opciones, signal: ctrl.signal, cache: 'no-store' });
    let body = null;
    try { body = await res.json(); } catch { /* sin cuerpo */ }
    if (res.status === 401) { mostrarVista('vLogin'); throw Object.assign(new Error('Sesión caducada.'), { auth: true }); }
    if (!res.ok) throw Object.assign(new Error((body && body.error) || `Error ${res.status}`), { servidor: true });
    marcarRed(true);
    return body;
  } catch (err) {
    if (!err.servidor && !err.auth) { marcarRed(false); err.sinConexion = true; }
    throw err;
  } finally {
    clearTimeout(t);
  }
}
const postJson = (url, datos, metodo = 'POST') => pedir(url, {
  method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos),
});

// --- Vistas ---
function mostrarVista(id) {
  ['vLogin', 'vEscaner', 'vBuscar', 'vVenta'].forEach((v) => { $(v).hidden = v !== id; });
  if (id !== 'vEscaner') apagarCamara();
}
document.querySelectorAll('[data-volver]').forEach((b) => b.addEventListener('click', () => mostrarVista('vEscaner')));

function instalacionActual() { return $('instalacion').value; }

async function arrancar() {
  let me;
  try {
    me = await pedir('/api/puerta/me');
  } catch {
    me = memLeer().me || null; // sin conexión al abrir: se usa lo último que se supo
    if (!me) { mostrarVista('vLogin'); return; }
  }
  if (!me.authenticated) { mostrarVista('vLogin'); return; }
  memGuardar({ me });
  conf = me;
  $('quien').textContent = `👤 ${me.nombre}`;
  const elegida = memLeer().instalacion;
  $('instalacion').innerHTML = me.instalaciones.map((i) =>
    `<option value="${escapeHtml(i.id)}" ${i.id === elegida ? 'selected' : ''}>${escapeHtml(i.nombre)}</option>`).join('');
  pintarModo();
  pintarTiposVenta();
  mostrarVista('vEscaner');
  actualizarPie();
  refrescarLista();
  refrescarOcupacion();
}

$('instalacion').addEventListener('change', () => { memGuardar({ instalacion: instalacionActual() }); refrescarOcupacion(); });

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').textContent = '';
  try {
    await postJson('/api/puerta/login', { nombre: $('loginNombre').value, password: $('loginPass').value });
    $('loginPass').value = '';
    arrancar();
  } catch (err) {
    $('loginError').textContent = err.sinConexion ? 'Sin conexión. Inténtalo cuando haya internet.' : err.message;
  }
});

$('salirBtn').addEventListener('click', async () => {
  if (pendientes().length) {
    $('pie').textContent = `Hay ${pendientes().length} escaneos sin subir. Espera a tener conexión antes de cerrar sesión.`;
    return;
  }
  try { await postJson('/api/puerta/logout', {}); } catch { /* da igual */ }
  memGuardar({ me: null });
  mostrarVista('vLogin');
});

// --- Modo entrada / salida ---
function pintarModo() {
  $('modoEntrada').setAttribute('aria-pressed', String(modo === 'entrada'));
  $('modoSalida').setAttribute('aria-pressed', String(modo === 'salida'));
  $('contadorSalida').hidden = modo !== 'salida';
  $('contadorMenos').hidden = modo !== 'salida';
  document.body.classList.toggle('modo-salida', modo === 'salida');
}
$('modoEntrada').addEventListener('click', () => { modo = 'entrada'; pintarModo(); });
$('modoSalida').addEventListener('click', () => { modo = 'salida'; pintarModo(); });

// --- Cámara (se apaga sola) ---
async function encenderCamara() {
  if (flujo) { programarApagado(); return; }
  try {
    flujo = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
    video.srcObject = flujo;
    await video.play();
    $('camaraOff').hidden = true;
    programarApagado();
    requestAnimationFrame(leerFotograma);
  } catch {
    $('camaraOff').innerHTML = 'No se puede abrir la cámara.<br>Revisa los permisos o teclea el número.';
  }
}
function apagarCamara() {
  clearTimeout(temporizadorCamara);
  if (flujo) flujo.getTracks().forEach((t) => t.stop());
  flujo = null;
  video.srcObject = null;
  $('camaraOff').hidden = false;
  $('camaraOff').innerHTML = '📷<br>Toca para encender la cámara';
}
function programarApagado() {
  clearTimeout(temporizadorCamara);
  temporizadorCamara = setTimeout(apagarCamara, CAMARA_APAGAR_MS);
}
$('camaraOff').addEventListener('click', encenderCamara);
$('cajaVideo').addEventListener('click', () => { if (flujo) programarApagado(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) apagarCamara(); });

function leerFotograma() {
  if (!flujo) return;
  if (!ocupado && video.readyState === video.HAVE_ENOUGH_DATA) {
    const escala = Math.min(1, 640 / video.videoWidth);
    lienzo.width = Math.round(video.videoWidth * escala);
    lienzo.height = Math.round(video.videoHeight * escala);
    ctx.drawImage(video, 0, 0, lienzo.width, lienzo.height);
    const img = ctx.getImageData(0, 0, lienzo.width, lienzo.height);
    const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    if (qr && qr.data) {
      const ahora = Date.now();
      if (qr.data !== ultimoLeido || ahora - ultimoLeidoEn > MISMO_QR_MS) {
        ultimoLeido = qr.data;
        ultimoLeidoEn = ahora;
        programarApagado();
        validar(qr.data);
      }
    }
  }
  requestAnimationFrame(leerFotograma);
}

// --- Aviso visual y sonoro ---
function pitido(bien) {
  try {
    if (navigator.vibrate) navigator.vibrate(bien ? 120 : [200, 100, 200]);
    const audio = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audio.createOscillator();
    osc.frequency.value = bien ? 880 : 220;
    osc.connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + (bien ? 0.15 : 0.4));
  } catch { /* sin sonido */ }
}

/**
 * Enseña el resultado en la franja de debajo de la cámara y lo apunta en la lista de últimas lecturas.
 * No tapa la pantalla ni pide tocar nada: la cámara sigue leyendo la siguiente entrada al momento.
 */
function mostrar(clase, icono, titulo, detalle, deshacer, resumen) {
  const bien = clase === 'res-valida' || clase === 'res-salida';
  pitido(bien);
  const barra = $('ultimo');
  barra.className = `control-ultimo ${clase}`;
  void barra.offsetWidth; // reinicia la animación de «nuevo»
  barra.classList.add('nuevo');
  $('resIcono').textContent = icono;
  $('resTitulo').textContent = titulo;
  $('resDetalle').innerHTML = detalle;
  barra.hidden = false;
  ultimoAcceso = deshacer || null;
  $('deshacerBtn').hidden = !deshacer;

  const caja = $('cajaVideo');
  caja.classList.remove('flash-ok', 'flash-aviso', 'flash-mal');
  void caja.offsetWidth;
  caja.classList.add(bien ? 'flash-ok' : clase === 'res-usada' ? 'flash-aviso' : 'flash-mal');

  const li = document.createElement('li');
  li.className = clase;
  li.innerHTML = `<span class="h-hora">${hora(Date.now())}</span><span class="h-icono">${escapeHtml(icono)}</span>`
    + `<span class="h-texto"><strong>${escapeHtml(titulo)}</strong> ${resumen ? `· ${escapeHtml(resumen)}` : ''}</span>`;
  const lista = $('historial');
  lista.prepend(li);
  while (lista.children.length > HISTORIAL_MAX) lista.lastChild.remove();
  ultimoItem = li;

  // Pasados unos segundos la franja se atenúa, para que se note cuándo llega una lectura nueva.
  clearTimeout(temporizadorResultado);
  temporizadorResultado = setTimeout(() => barra.classList.add('vieja'), 6000);
  ocupado = false;
}
let ultimoItem = null;

function quienHtml(e, sinConexion) {
  return `${escapeHtml(e.comprador || '')}${e.invitacion ? ' (invitación)' : ''} · <span class="resultado-num">${escapeHtml(e.numero || '')}</span>`
    + (sinConexion ? '<br><small>📵 Sin conexión: se subirá al volver internet</small>' : '');
}
const quien = (e) => [e.comprador, e.numero].filter(Boolean).join(' · ');

// --- Validar ---
async function validar(texto) {
  ocupado = true;
  const numero = normalizar(texto);
  if (!numero) {
    mostrar('res-error', '✏️', 'Número mal escrito', 'Revisa las 9 cifras y vuelve a escribirlo.');
    return;
  }
  try {
    const r = await postJson('/api/puerta/validar', { codigo: numero, modo, instalacion: instalacionActual() });
    pintarResultado(r);
    if (r.ocupacion) pintarOcupacion(r.ocupacion);
    if (r.resultado === 'valida' || r.resultado === 'salida') apuntarEnLista(numero, modo, Date.now());
  } catch (err) {
    if (err.sinConexion) return validarSinConexion(numero);
    if (err.auth) { ocupado = false; return; }
    mostrar('res-error', '⚠️', 'Error', escapeHtml(err.message));
  }
}

function pintarResultado(r) {
  const e = r.entrada || {};
  if (r.resultado === 'valida') {
    mostrar('res-valida', '✅', 'OK · Puede entrar', quienHtml(e), { acceso_id: r.acceso_id }, quien(e));
  } else if (r.resultado === 'salida') {
    mostrar('res-salida', '↩️', 'Salida registrada', quienHtml(e), { acceso_id: r.acceso_id }, quien(e));
  } else if (r.resultado === 'espera') {
    mostrar('res-usada', '⏱️', `Todavía no · a las ${hora(r.puede_desde)}`,
      `${quienHtml(e)}<br>Entró a las ${hora(r.ultima_entrada)}${r.ultima_instalacion ? ` en ${escapeHtml(r.ultima_instalacion)}` : ''}.`,
      null, quien(e));
  } else if (r.resultado === 'anulada') {
    mostrar('res-error', '❌', 'Entrada anulada', `${quienHtml(e)}<br>Se devolvió el dinero: no es válida.`, null, quien(e));
  } else if (r.resultado === 'mal_escrito') {
    mostrar('res-error', '✏️', 'Número mal escrito', 'Revisa las 9 cifras y vuelve a escribirlo.');
  } else {
    mostrar('res-error', '❌', 'No existe', 'Este número no corresponde a ninguna entrada de la Turia Cup.');
  }
}

// --- Modo sin conexión ---
// La primera vez (o si es de otro día) se descarga entera; después solo lo que ha cambiado.
async function refrescarLista() {
  const vieja = memLeer().lista;
  const sirve = vieja && Date.now() - Date.parse(vieja.generada) < 12 * 3600 * 1000;
  try {
    const nueva = await pedir(`/api/puerta/offline${sirve ? `?desde=${encodeURIComponent(vieja.generada)}` : ''}`);
    let lista = nueva;
    if (sirve && nueva.parcial) {
      const porNumero = new Map(vieja.entradas.map((e) => [e.n, e]));
      nueva.entradas.forEach((e) => { if (e.v) porNumero.set(e.n, e); else porNumero.delete(e.n); });
      lista = { ...nueva, entradas: [...porNumero.values()] };
    }
    memGuardar({ lista });
    conf.minutos = lista.minutos;
  } catch { /* se queda la última */ }
  actualizarPie();
}

function apuntarEnLista(numero, tipo, t) {
  if (tipo !== 'entrada') return;
  const mem = memLeer();
  if (!mem.lista) return;
  const e = mem.lista.entradas.find((x) => x.n === numero);
  if (e) { e.u = t; memGuardar({ lista: mem.lista }); }
}

function validarSinConexion(numero) {
  const lista = memLeer().lista;
  if (!lista) {
    mostrar('res-error', '📵', 'Sin conexión', 'Este móvil todavía no tiene la lista de entradas. Conéctate a internet un momento.');
    return;
  }
  const e = lista.entradas.find((x) => x.n === numero);
  if (!e) {
    mostrar('res-error', '❌', 'No está en la lista',
      'Sin conexión no se puede comprobar. Si la compró hace un rato, puede que la lista del móvil no la tenga: búscala cuando vuelva internet.');
    return;
  }
  const info = { tipo: e.t, comprador: e.c, numero: bonito(e.n) };
  const ahora = Date.now();
  const minutos = lista.minutos ?? conf.minutos;
  if (modo === 'entrada' && e.u && ahora - e.u < minutos * 60000) {
    mostrar('res-usada', '⏱️', `Todavía no · a las ${hora(e.u + minutos * 60000)}`,
      `${quienHtml(info, true)}<br>Entró a las ${hora(e.u)}.`,
      null, quien(info));
    return;
  }
  const uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  memGuardar({ cola: [...pendientes(), { uid, codigo: numero, modo, instalacion: instalacionActual(), t: ahora }] });
  apuntarEnLista(numero, modo, ahora);
  actualizarPie();
  mostrar(modo === 'entrada' ? 'res-valida' : 'res-salida', modo === 'entrada' ? '✅' : '↩️',
    modo === 'entrada' ? 'OK · Puede entrar' : 'Salida registrada', quienHtml(info, true), { uid }, `${quien(info)} · sin conexión`);
}

let subiendo = false;
async function subirPendientes() {
  const cola = pendientes();
  if (!cola.length || subiendo) return;
  subiendo = true;
  try {
    const r = await postJson('/api/puerta/sincronizar', { eventos: cola.slice(0, 200) });
    const subidos = new Set(r.recibidos || []);
    memGuardar({ cola: pendientes().filter((ev) => !subidos.has(ev.uid)) });
  } catch { /* se reintenta luego */ }
  subiendo = false;
  actualizarPie();
}

function marcarRed(ok) {
  $('estadoRed').classList.toggle('sin-red', !ok);
  $('estadoRed').title = ok ? 'Con conexión' : 'Sin conexión';
}

function actualizarPie() {
  const mem = memLeer();
  const n = (mem.cola || []).length;
  const lista = mem.lista;
  const partes = [];
  partes.push(`Tiempo entre entradas: ${conf.minutos} min`);
  if (lista) partes.push(`lista sin conexión: ${lista.entradas.length} entradas (${hora(lista.generada)})`);
  if (n) partes.push(`⏳ ${n} escaneos pendientes de subir`);
  $('pie').textContent = partes.join(' · ');
}

async function refrescarOcupacion() {
  try {
    const r = await pedir('/api/puerta/ocupacion');
    pintarOcupacion(r.ocupacion);
    if (r.minutos !== undefined) { conf.minutos = r.minutos; actualizarPie(); }
  } catch { /* se queda la última */ }
}
function pintarOcupacion(ocupacion) {
  const o = (ocupacion || []).find((x) => x.id === instalacionActual());
  $('dentroAhora').textContent = o ? (o.cerrada ? '0 (cerrada)' : o.dentro) : '–';
}

setInterval(() => { if (!document.hidden) subirPendientes(); }, 20000);
setInterval(() => { if (!document.hidden) refrescarLista(); }, REFRESCO_LISTA_MS);
setInterval(() => { if (!document.hidden) refrescarOcupacion(); }, REFRESCO_OCUPACION_MS);
window.addEventListener('online', () => { marcarRed(true); subirPendientes(); });
window.addEventListener('offline', () => marcarRed(false));

// --- Deshacer ---
$('deshacerBtn').addEventListener('click', async () => {
  const d = ultimoAcceso;
  if (!d) return;
  ultimoAcceso = null;
  $('deshacerBtn').hidden = true;
  if (d.uid) {
    memGuardar({ cola: pendientes().filter((ev) => ev.uid !== d.uid) });
    actualizarPie();
  } else {
    try { await postJson('/api/puerta/deshacer', { acceso_id: d.acceso_id }); } catch (err) { $('pie').textContent = err.message; return; }
  }
  ultimoLeido = '';
  $('ultimo').className = 'control-ultimo res-deshecha';
  $('resIcono').textContent = '↶';
  $('resTitulo').textContent = 'Lectura deshecha';
  if (ultimoItem) ultimoItem.classList.add('deshecha');
});

// --- Número tecleado ---
$('manualCodigo').addEventListener('input', (e) => {
  const d = e.target.value.replace(/\D/g, '').slice(0, 9);
  e.target.value = d.replace(/(\d{3})(?=\d)/g, '$1 ');
});
$('manualForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('manualCodigo').value.trim();
  if (!v) return;
  $('manualCodigo').value = '';
  $('manualCodigo').blur();
  validar(v);
});

// --- Contador de salidas sin escanear ---
async function contarSalida(n) {
  const boton = n > 0 ? $('contadorSalida') : $('contadorMenos');
  boton.disabled = true;
  try {
    const r = await postJson('/api/puerta/salida', { instalacion: instalacionActual(), n });
    pintarOcupacion(r.ocupacion);
  } catch (err) {
    if (err.sinConexion) {
      const uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      memGuardar({ cola: [...pendientes(), { uid, anonima: true, n, instalacion: instalacionActual(), t: Date.now() }] });
      actualizarPie();
    } else {
      $('pie').textContent = err.message;
    }
  }
  pitido(true);
  boton.disabled = false;
}
$('contadorSalida').addEventListener('click', () => contarSalida(1));
$('contadorMenos').addEventListener('click', () => contarSalida(-1));

// --- Buscar persona ---
$('abrirBuscar').addEventListener('click', () => {
  mostrarVista('vBuscar');
  $('buscarResultados').innerHTML = '';
  $('buscarError').textContent = '';
  $('buscarTexto').focus();
});
$('buscarForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('buscarError').textContent = '';
  $('buscarResultados').innerHTML = '<p>Buscando…</p>';
  try {
    const { resultados } = await pedir(`/api/puerta/buscar?q=${encodeURIComponent($('buscarTexto').value.trim())}`);
    const nombreInst = (id) => (conf.instalaciones.find((i) => i.id === id) || {}).nombre || '';
    $('buscarResultados').innerHTML = resultados.length ? resultados.map((r) => `
      <div class="control-item ${r.valida ? '' : 'no-valida'}">
        <div><strong>${escapeHtml(r.nombre)}</strong><br>
          <small>${escapeHtml(r.email || '')}${r.telefono ? ` · ${escapeHtml(r.telefono)}` : ''}</small><br>
          <span class="resultado-num">${escapeHtml(r.numero_bonito)}</span>
          <small> · ${r.valida ? (r.ultimo ? `${r.ultimo.tipo === 'entrada' ? 'Entró' : 'Salió'} a las ${hora(r.ultimo.momento)} ${escapeHtml(nombreInst(r.ultimo.instalacion))}` : 'Sin usar') : 'ANULADA'}</small>
        </div>
        ${r.valida ? `<button type="button" class="btn btn-primary" data-validar="${escapeHtml(r.numero)}">${modo === 'entrada' ? 'Dar entrada' : 'Dar salida'}</button>` : ''}
      </div>`).join('') : '<p>No hay nadie con esos datos.</p>';
  } catch (err) {
    $('buscarResultados').innerHTML = '';
    $('buscarError').textContent = err.sinConexion ? 'Sin conexión: la búsqueda necesita internet.' : err.message;
  }
});
$('buscarResultados').addEventListener('click', (e) => {
  const b = e.target.closest('[data-validar]');
  if (!b) return;
  mostrarVista('vEscaner');
  validar(b.dataset.validar);
});

// --- Venta en puerta ---
function pintarTiposVenta() {
  $('ventaTipos').innerHTML = conf.tipos.length ? conf.tipos.map((t) => `
    <div class="control-tipo">
      <div><strong>${escapeHtml(t.nombre)}</strong><br><small>${euros(t.precio_cents)}</small></div>
      <div class="control-cant">
        <button type="button" data-tipo="${t.id}" data-d="-1" aria-label="Quitar">−</button>
        <span id="cant-${t.id}">${cantidades[t.id] || 0}</span>
        <button type="button" data-tipo="${t.id}" data-d="1" aria-label="Añadir">+</button>
      </div>
    </div>`).join('') : '<p>No hay ningún tipo de entrada activo. Créalo en el panel.</p>';
  pintarTotalVenta();
}
function pintarTotalVenta() {
  const total = conf.tipos.reduce((s, t) => s + (cantidades[t.id] || 0) * t.precio_cents, 0);
  $('ventaTotal').textContent = euros(total);
}
$('ventaTipos').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tipo]');
  if (!b) return;
  const id = Number(b.dataset.tipo);
  cantidades[id] = Math.max(0, Math.min(20, (cantidades[id] || 0) + Number(b.dataset.d)));
  $(`cant-${id}`).textContent = cantidades[id];
  pintarTotalVenta();
});
document.querySelectorAll('[data-metodo]').forEach((b) => b.addEventListener('click', () => {
  metodoVenta = b.dataset.metodo;
  document.querySelectorAll('[data-metodo]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
}));
$('ventaEmail').addEventListener('input', () => { $('ventaEmailGrande').textContent = $('ventaEmail').value.trim(); });

function resetVenta() {
  Object.keys(cantidades).forEach((k) => { cantidades[k] = 0; });
  if (conf.tipos.length === 1) cantidades[conf.tipos[0].id] = 1;
  ['ventaEmail', 'ventaNombre', 'ventaTelefono'].forEach((id) => { $(id).value = ''; });
  $('ventaEmailGrande').textContent = '';
  $('ventaError').textContent = '';
  $('ventaForm').hidden = false;
  $('ventaHecha').hidden = true;
  pintarTiposVenta();
}
$('abrirVenta').addEventListener('click', () => { resetVenta(); mostrarVista('vVenta'); });
$('nuevaVenta').addEventListener('click', resetVenta);

$('ventaForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('ventaError').textContent = '';
  const items = conf.tipos.map((t) => ({ tipo_id: t.id, cantidad: cantidades[t.id] || 0 })).filter((i) => i.cantidad);
  const btn = $('ventaBtn');
  btn.disabled = true;
  try {
    const r = await postJson('/api/puerta/venta', {
      instalacion: instalacionActual(), email: $('ventaEmail').value, nombre: $('ventaNombre').value,
      telefono: $('ventaTelefono').value, metodo: metodoVenta, items,
    });
    ventaPedidoId = r.pedido_id;
    $('ventaResumen').innerHTML = `${r.entradas} ${r.entradas === 1 ? 'entrada' : 'entradas'} · ${euros(r.total_cents)} `
      + `(${metodoVenta})<br>${r.enviado ? '✉️ Email enviado a' : '⚠️ No se ha podido enviar el email a'} <strong>${escapeHtml(r.email)}</strong>`
      + (r.telefono ? `<br>${r.whatsapp ? '💬 WhatsApp enviado al' : '⚠️ No se ha podido enviar el WhatsApp al'} <strong>${escapeHtml(r.telefono)}</strong>` : '');
    $('corregirEmail').value = r.email;
    $('corregirTelefono').value = r.telefono || '';
    $('corregirMsg').textContent = '';
    $('ventaForm').hidden = true;
    $('ventaHecha').hidden = false;
  } catch (err) {
    $('ventaError').textContent = err.sinConexion ? 'Sin conexión: la venta en puerta necesita internet.' : err.message;
  }
  btn.disabled = false;
});

$('corregirForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await postJson(`/api/puerta/venta/${ventaPedidoId}/email`, {
      email: $('corregirEmail').value, telefono: $('corregirTelefono').value,
    }, 'PUT');
    const partes = [r.enviado ? `email a ${r.email}` : 'el email NO se ha podido enviar'];
    if (r.telefono) partes.push(r.whatsapp ? `WhatsApp al ${r.telefono}` : 'el WhatsApp NO se ha podido enviar');
    $('corregirMsg').textContent = `Reenviadas: ${partes.join(' · ')}.`;
  } catch (err) {
    $('corregirMsg').textContent = err.sinConexion ? 'Sin conexión.' : err.message;
  }
});

arrancar();
