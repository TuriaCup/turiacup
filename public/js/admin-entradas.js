// Pestaña «Entradas» del panel: venta, gente dentro, ajustes de la puerta, informe del día (gráfica por hora y
// cuadre de caja), tipos de entrada, invitaciones, rifa y pedidos.
// Script clásico: usa `panels`, `fetchJson` y `escapeHtml` de admin.js / utils.js.

let entradasEstado = null;
let tipoEditando = null;
let refrescoEntradas = null;

const COLORES_INSTALACION = ['#257de0', '#f47230', '#00b894']; // validados (CVD) para la gráfica

function eurosAdmin(cents) {
  return `${(Number(cents || 0) / 100).toFixed(2).replace('.', ',')} €`;
}
function horaAdmin(iso) {
  return new Date(iso).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function desdeSqlAdmin(t) {
  return `${String(t).replace(' ', 'T')}Z`;
}
function nombreInstalacion(id) {
  const i = (entradasEstado?.instalaciones || []).find((x) => x.id === id);
  return i ? i.nombre : (id || '—');
}
function postAdmin(url, datos, metodo = 'POST') {
  return fetchJson(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos) });
}

const ESTADOS_PEDIDO = {
  pagado: '<span class="entregada">Pagado</span>',
  pendiente: '<span class="pendiente">Pago sin terminar</span>',
  caducado: '<span class="pendiente">No pagado</span>',
  reembolsado: '<span class="entregas-pendiente">Reembolsado</span>',
};
const METODOS = { stripe: 'Web', efectivo: 'Puerta · efectivo', tarjeta: 'Puerta · tarjeta', invitacion: 'Invitación' };

function renderEntradasTab() {
  panels.entradas.innerHTML = `
    <div class="import-box">
      <h2>Venta de entradas</h2>
      <div id="ventaEstado"><p>Cargando…</p></div>
      <p class="feedback" id="ventaFeedback"></p>
    </div>

    <div class="import-box">
      <div class="admin-toolbar">
        <h2>Ahora mismo</h2>
        <button class="btn-small" data-accion="refrescar">Actualizar</button>
      </div>
      <div id="entradasAhora"></div>
    </div>

    <div class="import-box">
      <h2>Puerta</h2>
      <form id="puertaForm" class="inline-form puerta-form"></form>
    </div>

    <div class="import-box">
      <div class="admin-toolbar">
        <h2>Informe del día</h2>
        <select id="informeDia" class="buscar-pedidos" aria-label="Día"></select>
      </div>
      <div id="informe"><p>Cargando…</p></div>
    </div>

    <div class="import-box">
      <div class="admin-toolbar">
        <h2>Tipos de entrada</h2>
        <button class="btn-small primary" id="nuevoTipoBtn">+ Nuevo tipo</button>
      </div>
      <div id="tipoFormContainer"></div>
      <div id="tiposTabla"></div>
    </div>

    <div class="import-box">
      <h2>Invitaciones</h2>
      <p>Entradas gratis (patrocinadores, árbitros, familias…). Llevan QR igual que las compradas y se envían por email.</p>
      <form id="invitacionForm" class="inline-form">
        <div class="form-row"><label for="invNombre">Para quién *</label><input id="invNombre" maxlength="120" required></div>
        <div class="form-row"><label for="invEmail">Email</label><input id="invEmail" type="email" maxlength="180" placeholder="Opcional"></div>
        <div class="form-row"><label for="invTelefono">Móvil (WhatsApp)</label><input id="invTelefono" type="tel" maxlength="20" placeholder="Opcional"></div>
        <div class="form-row"><label for="invCantidad">Cuántas *</label><input id="invCantidad" type="number" min="1" max="50" value="1" required></div>
        <div class="form-row"><label for="invNota">Motivo</label><input id="invNota" maxlength="120" placeholder="Patrocinador, árbitro…"></div>
        <div class="form-actions"><button class="btn-small primary" type="submit">Crear invitación</button></div>
        <p class="feedback" id="invFeedback" style="grid-column: 1 / -1"></p>
      </form>
    </div>

    <div class="import-box">
      <h2>Rifa</h2>
      <p>Cada entrada tiene su número de rifa (impreso en la entrada). Quien ya ha salido en un sorteo no vuelve a salir.</p>
      <form id="sorteoForm" class="inline-form">
        <div class="form-row"><label for="sorteoPremio">Premio</label><input id="sorteoPremio" maxlength="120" placeholder="Camiseta oficial"></div>
        <label class="check-linea"><input type="checkbox" id="sorteoPresentes" checked> Solo entradas que han entrado hoy (que estén en el torneo)</label>
        <label class="check-linea"><input type="checkbox" id="sorteoInvitaciones"> Incluir invitaciones</label>
        <div class="form-actions"><button class="btn-small primary" type="submit">🎟️ Sortear</button></div>
      </form>
      <div id="sorteoResultado"></div>
      <div id="sorteosLista"></div>
    </div>

    <div class="import-box">
      <div class="admin-toolbar">
        <h2>Pedidos</h2>
        <form id="buscarPedidosForm" class="enlace-celda">
          <input type="search" id="buscarPedidos" placeholder="Nombre, email, teléfono o nº" class="buscar-pedidos">
          <button class="btn-small" type="submit">Buscar</button>
        </form>
      </div>
      <p class="feedback" id="pedidosFeedback"></p>
      <div id="pedidosTabla"><p>Cargando…</p></div>
    </div>
  `;

  document.getElementById('nuevoTipoBtn').addEventListener('click', () => mostrarFormTipo(null));
  document.getElementById('buscarPedidosForm').addEventListener('submit', (e) => {
    e.preventDefault();
    cargarPedidos(document.getElementById('buscarPedidos').value.trim());
  });
  document.getElementById('invitacionForm').addEventListener('submit', crearInvitacion);
  document.getElementById('sorteoForm').addEventListener('submit', sortear);
  document.getElementById('puertaForm').addEventListener('submit', guardarPuerta);
  document.getElementById('informeDia').addEventListener('change', (e) => cargarInforme(e.target.value));
  panels.entradas.onclick = clickEntradas;

  cargarResumenEntradas();
  cargarInforme('');
  cargarSorteos();
  cargarPedidos('');

  // Mientras la pestaña está abierta, «Ahora mismo» se actualiza cada minuto.
  clearInterval(refrescoEntradas);
  refrescoEntradas = setInterval(() => {
    if (panels.entradas.hidden || document.hidden) return;
    cargarAhora();
  }, 60000);
}

// Refresco ligero: solo la gente dentro y las entradas de hoy (lee 3 filas de la base de datos).
async function cargarAhora() {
  if (!entradasEstado) return;
  try {
    const { ocupacion } = await fetchJson('/api/admin/entradas/ahora');
    entradasEstado.ocupacion = ocupacion;
    entradasEstado.totales.accesos_hoy = ocupacion.reduce((n, o) => n + o.entradas_hoy, 0);
    pintarAhora();
  } catch { /* se queda lo último */ }
}

async function cargarResumenEntradas(soloAhora) {
  try {
    entradasEstado = await fetchJson('/api/admin/entradas');
  } catch (err) {
    document.getElementById('ventaEstado').innerHTML = `<p>${escapeHtml(err.message)}</p>`;
    return;
  }
  pintarAhora();
  if (soloAhora) return;
  pintarVenta();
  pintarPuerta();
  pintarTipos();
}

function pintarVenta() {
  const e = entradasEstado;
  const avisos = [];
  if (!e.stripe_configurado) avisos.push('Falta la clave de Stripe (<code>STRIPE_SECRET_KEY</code>). Sin ella no se puede vender por la web.');
  if (e.stripe_configurado && !e.webhook_configurado) {
    avisos.push('Falta el secreto de avisos de Stripe (<code>STRIPE_WEBHOOK_SECRET</code>). Se puede vender, pero si un comprador cierra la ventana justo después de pagar, sus entradas no se generan hasta que vuelva a abrir su enlace.');
  }
  if (!e.email_configurado) avisos.push('El email (Resend) no está configurado: nadie recibirá sus entradas por correo.');
  if (!e.whatsapp_configurado) avisos.push('WhatsApp (Twilio) no está configurado: las entradas solo se envían por email. Ver README, «Envío por WhatsApp».');
  if (!e.puerta_configurada) avisos.push('Falta la contraseña de la puerta (<code>PUERTA_PASSWORD</code>): el personal de control de accesos no puede entrar al escáner (tú sí, con la sesión de admin).');

  document.getElementById('ventaEstado').innerHTML = `
    ${e.stripe_pruebas ? '<p class="aviso-stripe">🧪 Stripe está en <strong>modo pruebas</strong>: los pagos no son reales (tarjeta 4242 4242 4242 4242).</p>' : ''}
    ${avisos.map((a) => `<p class="aviso-stripe">⚠️ ${a}</p>`).join('')}
    <p>${e.venta_abierta
      ? '🟢 <strong>Venta por la web abierta</strong>: cualquiera puede comprar en <a href="/entradas.html" target="_blank">turiacup.com/entradas.html</a>.'
      : '🔒 <strong>Venta por la web cerrada</strong>: la página de entradas dice que la venta aún no está disponible. (La venta en puerta funciona igual.)'}</p>
    <div class="form-actions">
      <button class="btn-small ${e.venta_abierta ? 'danger' : 'primary'}" data-accion="toggle-venta">
        ${e.venta_abierta ? 'Cerrar la venta por la web' : 'Abrir la venta por la web'}
      </button>
      <a class="btn-small" href="/control-acceso.html" target="_blank">📷 Abrir el escáner de la puerta</a>
    </div>`;
}

function pintarAhora() {
  const t = entradasEstado.totales || {};
  const ocup = entradasEstado.ocupacion || [];
  const dentroTotal = ocup.reduce((s, o) => s + o.dentro, 0);
  document.getElementById('entradasAhora').innerHTML = `
    <div class="entradas-cifras">
      ${ocup.map((o) => `<div><strong>${o.dentro}</strong><span>dentro en ${escapeHtml(o.nombre)}${o.cerrada ? ' (cerrada)' : ''}</span></div>`).join('')}
    </div>
    <div class="entradas-cifras">
      <div><strong>${dentroTotal}</strong><span>dentro en total (aprox.)</span></div>
      <div><strong>${t.accesos_hoy || 0}</strong><span>entradas registradas hoy</span></div>
      <div><strong>${t.entradas || 0}</strong><span>entradas vendidas${t.invitaciones ? ` + ${t.invitaciones} invitaciones` : ''}</span></div>
      <div><strong>${eurosAdmin(t.ingresos_cents)}</strong><span>cobrado: ${eurosAdmin(t.web_cents)} web · ${eurosAdmin(t.puerta_cents)} puerta</span></div>
    </div>
    <p class="import-formato">«Dentro» es aproximado: cuenta las entradas escaneadas, resta las salidas (escaneadas o con el contador +1)
      y da por salido a quien vuelve a entrar o entra en otra instalación. A la hora de cierre de cada instalación vuelve a 0.
      ${t.reembolsados ? `<br>${t.reembolsados} pedido(s) reembolsado(s) no cuentan.` : ''}</p>`;
}

function pintarPuerta() {
  const e = entradasEstado;
  document.getElementById('puertaForm').innerHTML = `
    <div class="form-row">
      <label for="puertaMinutos">Tiempo mínimo entre entradas (minutos)</label>
      <input type="number" id="puertaMinutos" min="0" max="600" step="1" value="${e.minutos}">
    </div>
    ${e.instalaciones.map((i) => `
      <div class="form-row">
        <label for="cierre-${escapeHtml(i.id)}">Cierre de ${escapeHtml(i.nombre)}</label>
        <input type="time" id="cierre-${escapeHtml(i.id)}" data-cierre="${escapeHtml(i.id)}" value="${escapeHtml(i.cierre || '')}">
      </div>`).join('')}
    <p class="import-formato" style="grid-column: 1 / -1; margin: 0">Una misma entrada no puede volver a entrar hasta que pase este tiempo
      desde su última entrada (en cualquier instalación). La hora de cierre pone a cero el contador de gente dentro; déjala vacía si no la sabes.
      Los cambios llegan a los móviles de la puerta en menos de un minuto.</p>
    <div class="form-actions"><button class="btn-small primary" type="submit">Guardar</button>
      <span class="feedback" id="puertaFeedback"></span></div>`;
}

async function guardarPuerta(ev) {
  ev.preventDefault();
  const fb = document.getElementById('puertaFeedback');
  fb.className = 'feedback';
  const cierres = {};
  document.querySelectorAll('[data-cierre]').forEach((i) => { cierres[i.dataset.cierre] = i.value; });
  try {
    await postAdmin('/api/admin/entradas/puerta', { minutos: Number(document.getElementById('puertaMinutos').value), cierres }, 'PUT');
    fb.textContent = 'Guardado.';
    fb.classList.add('success');
    cargarAhora();
  } catch (err) {
    fb.textContent = err.message;
    fb.classList.add('error');
  }
}

// --- Informe del día: gráfica de entradas por hora y cuadre de caja ---

async function cargarInforme(dia) {
  const cont = document.getElementById('informe');
  let d;
  try {
    d = await fetchJson(`/api/admin/entradas/informe${dia ? `?dia=${encodeURIComponent(dia)}` : ''}`);
  } catch (err) {
    cont.innerHTML = `<p>${escapeHtml(err.message)}</p>`;
    return;
  }
  const sel = document.getElementById('informeDia');
  const dias = [...new Set([d.dia, ...d.dias])].sort().reverse();
  sel.innerHTML = dias.map((x) => `<option value="${x}" ${x === d.dia ? 'selected' : ''}>${new Date(`${x}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })}</option>`).join('');

  const caja = d.caja.sort((a, b) => (a.instalacion || '').localeCompare(b.instalacion || '') || (a.vendido_por || '').localeCompare(b.vendido_por || ''));
  const totalCaja = caja.reduce((s, c) => s + c.cents, 0);
  cont.innerHTML = `
    <h3>Entradas por hora</h3>
    ${graficaPorHora(d.por_hora)}
    <h3>Cuadre de caja (venta en puerta)</h3>
    ${caja.length ? `
      <table class="admin-table">
        <thead><tr><th>Instalación</th><th>Vendió</th><th>Pago</th><th>Entradas</th><th>Importe</th></tr></thead>
        <tbody>${caja.map((c) => `<tr><td>${escapeHtml(nombreInstalacion(c.instalacion))}</td><td>${escapeHtml(c.vendido_por || '—')}</td>
          <td>${c.metodo === 'efectivo' ? 'Efectivo' : 'Tarjeta'}</td><td class="num">${c.entradas}</td><td class="num">${eurosAdmin(c.cents)}</td></tr>`).join('')}
          <tr><td colspan="4"><strong>Total</strong></td><td class="num"><strong>${eurosAdmin(totalCaja)}</strong></td></tr>
        </tbody>
      </table>` : '<p>Ese día no hubo ventas en la puerta.</p>'}`;
}

function graficaPorHora(porHora) {
  const inst = (entradasEstado?.instalaciones || []).map((i) => i.id).filter((id) => porHora[id]);
  Object.keys(porHora).forEach((id) => { if (!inst.includes(id)) inst.push(id); });
  if (!inst.length) return '<p>Ese día no se registró ninguna entrada.</p>';

  let desde = 23;
  let hasta = 0;
  inst.forEach((id) => porHora[id].forEach((n, h) => { if (n) { desde = Math.min(desde, h); hasta = Math.max(hasta, h); } }));
  const horas = [];
  for (let h = desde; h <= hasta; h++) horas.push(h);
  const max = Math.max(1, ...inst.flatMap((id) => horas.map((h) => porHora[id][h])));
  const paso = max <= 5 ? 1 : max <= 20 ? 5 : max <= 100 ? 20 : Math.ceil(max / 5 / 50) * 50;
  const tope = Math.ceil(max / paso) * paso;

  const W = 760;
  const H = 260;
  const m = { l: 40, r: 10, t: 12, b: 28 };
  const anchoGrupo = (W - m.l - m.r) / horas.length;
  const anchoBarra = Math.max(3, Math.min(22, (anchoGrupo - 8) / inst.length - 2));
  const y = (v) => m.t + (H - m.t - m.b) * (1 - v / tope);
  const color = (id) => COLORES_INSTALACION[(entradasEstado?.instalaciones || []).findIndex((i) => i.id === id)] || '#888';

  let svg = '';
  for (let v = 0; v <= tope; v += paso) {
    svg += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" class="g-grid"/>`
      + `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end" class="g-eje">${v}</text>`;
  }
  horas.forEach((h, gi) => {
    const x0 = m.l + gi * anchoGrupo + (anchoGrupo - inst.length * (anchoBarra + 2)) / 2;
    inst.forEach((id, si) => {
      const n = porHora[id][h];
      const x = x0 + si * (anchoBarra + 2);
      if (n) {
        const alto = Math.max(1, (H - m.b) - y(n));
        const r = Math.min(4, anchoBarra / 2, alto);
        svg += `<path d="M${x},${H - m.b} v${-(alto - r)} q0,${-r} ${r},${-r} h${anchoBarra - 2 * r} q${r},0 ${r},${r} v${alto - r} z" fill="${color(id)}"/>`;
      }
      svg += `<rect x="${x - 1}" y="${m.t}" width="${anchoBarra + 2}" height="${H - m.t - m.b}" fill="transparent"><title>${escapeHtml(nombreInstalacion(id))}, de ${h}:00 a ${h + 1}:00: ${n} entradas</title></rect>`;
    });
    svg += `<text x="${m.l + gi * anchoGrupo + anchoGrupo / 2}" y="${H - 8}" text-anchor="middle" class="g-eje">${h}h</text>`;
  });
  svg += `<line x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}" class="g-base"/>`;

  const leyenda = inst.map((id) => {
    const total = porHora[id].reduce((a, b) => a + b, 0);
    const pico = porHora[id].indexOf(Math.max(...porHora[id]));
    return `<span class="g-ley"><i style="background:${color(id)}"></i>${escapeHtml(nombreInstalacion(id))}: ${total} (más gente de ${pico}:00 a ${pico + 1}:00)</span>`;
  }).join('');
  const tabla = `<details class="g-tabla"><summary>Ver como tabla</summary><table class="admin-table">
    <thead><tr><th>Hora</th>${inst.map((id) => `<th>${escapeHtml(nombreInstalacion(id))}</th>`).join('')}</tr></thead>
    <tbody>${horas.map((h) => `<tr><td>${h}:00</td>${inst.map((id) => `<td class="num">${porHora[id][h]}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></details>`;
  return `<div class="g-leyenda">${leyenda}</div>
    <div class="g-caja"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Entradas por hora en cada instalación">${svg}</svg></div>${tabla}`;
}

// --- Tipos de entrada ---

function pintarTipos() {
  const tipos = entradasEstado.tipos;
  document.getElementById('tiposTabla').innerHTML = tipos.length ? `
    <table class="admin-table">
      <thead><tr><th>Orden</th><th>Nombre</th><th>Precio</th><th>Límite</th><th>Vendidas</th><th>A la venta</th><th></th></tr></thead>
      <tbody>${tipos.map((x) => `
        <tr>
          <td>${x.orden}</td>
          <td><strong>${escapeHtml(x.nombre)}</strong>${x.descripcion ? `<br><small>${escapeHtml(x.descripcion)}</small>` : ''}</td>
          <td>${eurosAdmin(x.precio_cents)}</td>
          <td>${x.stock == null ? 'Sin límite' : x.stock}</td>
          <td>${x.vendidas} · ${eurosAdmin(x.ingresos_cents)}</td>
          <td>${x.activo ? '🟢 Sí' : '⏸️ No'}</td>
          <td class="actions">
            <button class="btn-small" data-accion="editar-tipo" data-id="${x.id}">Editar</button>
            <button class="btn-small danger" data-accion="borrar-tipo" data-id="${x.id}">Borrar</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>` : '<p>Todavía no hay tipos de entrada. Crea la «Entrada general» (por ejemplo, 10 €) antes de abrir la venta.</p>';
}

function mostrarFormTipo(tipo) {
  tipoEditando = tipo;
  document.getElementById('tipoFormContainer').innerHTML = `
    <form class="inline-form" id="tipoForm">
      <div class="form-row">
        <label for="tipoNombre">Nombre *</label>
        <input type="text" id="tipoNombre" name="nombre" required maxlength="80" placeholder="Entrada general" value="${tipo ? escapeHtml(tipo.nombre) : ''}">
      </div>
      <div class="form-row">
        <label for="tipoPrecio">Precio (€) *</label>
        <input type="text" id="tipoPrecio" name="precio" required inputmode="decimal" placeholder="10,00"
          value="${tipo ? (tipo.precio_cents / 100).toFixed(2).replace('.', ',') : ''}">
      </div>
      <div class="form-row">
        <label for="tipoStock">Límite de unidades</label>
        <input type="number" id="tipoStock" name="stock" min="0" step="1" placeholder="Sin límite" value="${tipo && tipo.stock != null ? tipo.stock : ''}">
      </div>
      <div class="form-row">
        <label for="tipoOrden">Orden en la página</label>
        <input type="number" id="tipoOrden" name="orden" step="1" value="${tipo ? tipo.orden : 0}">
      </div>
      <div class="form-row" style="grid-column: 1 / -1">
        <label for="tipoDescripcion">Descripción (la ve el comprador)</label>
        <input type="text" id="tipoDescripcion" name="descripcion" maxlength="300" placeholder="Vale para todos los días y las tres instalaciones"
          value="${tipo && tipo.descripcion ? escapeHtml(tipo.descripcion) : ''}">
      </div>
      <label class="check-linea"><input type="checkbox" name="activo" ${!tipo || tipo.activo ? 'checked' : ''}>
        A la venta (si lo desmarcas, deja de venderse en la web y en la puerta)</label>
      <div class="form-actions">
        <button type="submit" class="btn-small primary">${tipo ? 'Guardar cambios' : 'Crear tipo'}</button>
        <button type="button" class="btn-small" data-accion="cancelar-tipo">Cancelar</button>
      </div>
      <p class="feedback" id="tipoFeedback" style="grid-column: 1 / -1"></p>
    </form>`;
  document.getElementById('tipoForm').addEventListener('submit', guardarTipo);
}

async function guardarTipo(e) {
  e.preventDefault();
  const f = e.target;
  const feedback = document.getElementById('tipoFeedback');
  feedback.className = 'feedback';
  try {
    await postAdmin(tipoEditando ? `/api/admin/entradas/tipos/${tipoEditando.id}` : '/api/admin/entradas/tipos', {
      nombre: f.nombre.value,
      precio: f.precio.value,
      stock: f.stock.value,
      orden: Number(f.orden.value || 0),
      descripcion: f.descripcion.value,
      activo: f.activo.checked,
    }, tipoEditando ? 'PUT' : 'POST');
    document.getElementById('tipoFormContainer').innerHTML = '';
    tipoEditando = null;
    cargarResumenEntradas();
  } catch (err) {
    feedback.textContent = err.message;
    feedback.classList.add('error');
  }
}

// --- Invitaciones ---

async function crearInvitacion(e) {
  e.preventDefault();
  const fb = document.getElementById('invFeedback');
  fb.className = 'feedback';
  fb.textContent = '';
  try {
    const r = await postAdmin('/api/admin/entradas/invitaciones', {
      nombre: document.getElementById('invNombre').value,
      email: document.getElementById('invEmail').value,
      telefono: document.getElementById('invTelefono').value,
      cantidad: Number(document.getElementById('invCantidad').value),
      nota: document.getElementById('invNota').value,
    });
    const enlace = `${location.origin}/entradas/${r.codigo}`;
    const canales = [r.enviado && 'email', r.whatsapp && 'WhatsApp'].filter(Boolean);
    fb.innerHTML = `${canales.length ? `Invitación creada y enviada por ${canales.join(' y ')}.` : 'Invitación creada (sin enviar).'}
      <a href="${escapeHtml(enlace)}" target="_blank">Ver las entradas</a> · puedes copiar ese enlace y mandarlo por WhatsApp.`;
    fb.classList.add('success');
    e.target.reset();
    cargarResumenEntradas();
    cargarPedidos('');
  } catch (err) {
    fb.textContent = err.message;
    fb.classList.add('error');
  }
}

// --- Rifa ---

async function sortear(e) {
  e.preventDefault();
  const cont = document.getElementById('sorteoResultado');
  try {
    const r = await postAdmin('/api/admin/entradas/sorteos', {
      premio: document.getElementById('sorteoPremio').value,
      solo_presentes_hoy: document.getElementById('sorteoPresentes').checked,
      incluir_invitaciones: document.getElementById('sorteoInvitaciones').checked,
    });
    const g = r.ganadora;
    cont.innerHTML = `<div class="rifa-ganadora">
      <span>Número premiado</span>
      <strong>${String(g.rifa).padStart(4, '0')}</strong>
      <p>${escapeHtml(g.nombre)}${g.email ? ` · ${escapeHtml(g.email)}` : ''}${g.telefono ? ` · ${escapeHtml(g.telefono)}` : ''}<br>
        <small>Entrada ${escapeHtml(g.numero)} · entre ${r.participantes} participantes</small></p>
    </div>`;
    cargarSorteos();
  } catch (err) {
    cont.innerHTML = `<p class="feedback error">${escapeHtml(err.message)}</p>`;
  }
}

async function cargarSorteos() {
  try {
    const { sorteos } = await fetchJson('/api/admin/entradas/sorteos');
    document.getElementById('sorteosLista').innerHTML = sorteos.length ? `
      <table class="admin-table">
        <thead><tr><th>Cuándo</th><th>Premio</th><th>Nº rifa</th><th>Ganador</th><th></th></tr></thead>
        <tbody>${sorteos.map((s) => `<tr class="${s.anulado ? 'fila-anulada' : ''}">
          <td>${escapeHtml(horaAdmin(desdeSqlAdmin(s.created_at)))}</td><td>${escapeHtml(s.premio || '—')}</td>
          <td><strong>${String(s.rifa).padStart(4, '0')}</strong></td>
          <td>${escapeHtml(s.nombre)}${s.telefono ? `<br><small>${escapeHtml(s.telefono)}</small>` : ''}</td>
          <td class="actions">${s.anulado ? 'No se presentó'
            : `<button class="btn-small" data-accion="anular-sorteo" data-id="${s.id}">No se presentó</button>`}</td></tr>`).join('')}
        </tbody>
      </table>` : '';
  } catch { /* nada */ }
}

// --- Pedidos ---

async function cargarPedidos(q) {
  const cont = document.getElementById('pedidosTabla');
  cont.innerHTML = '<p>Cargando…</p>';
  try {
    const { pedidos } = await fetchJson(`/api/admin/entradas/pedidos${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    if (!pedidos.length) {
      cont.innerHTML = `<p>${q ? 'No hay pedidos que coincidan.' : 'Todavía no hay pedidos.'}</p>`;
      return;
    }
    cont.innerHTML = `
      <div class="tabla-scroll"><table class="admin-table">
        <thead><tr><th>Fecha</th><th>Comprador</th><th>Entradas</th><th>Total</th><th>Canal</th><th>Estado</th><th>Usadas</th><th></th></tr></thead>
        <tbody>${pedidos.map((p) => `
          <tr>
            <td>${escapeHtml(formatFechaHora(desdeSqlAdmin(p.paid_at || p.created_at)))}</td>
            <td>${escapeHtml(p.nombre)}<br><small>${escapeHtml(p.email || 'sin email')}${p.telefono ? ` · ${escapeHtml(p.telefono)}` : ''}</small></td>
            <td>${escapeHtml(p.detalle || '')}</td>
            <td>${eurosAdmin(p.total_cents)}</td>
            <td>${escapeHtml(METODOS[p.metodo] || p.metodo)}${p.vendido_por && p.metodo !== 'stripe' ? `<br><small>${escapeHtml(p.vendido_por)}${p.instalacion ? ` · ${escapeHtml(nombreInstalacion(p.instalacion))}` : ''}</small>` : ''}
              ${p.nota ? `<br><small>${escapeHtml(p.nota)}</small>` : ''}</td>
            <td>${ESTADOS_PEDIDO[p.estado] || escapeHtml(p.estado)}
              ${p.estado === 'pagado' && p.email && !p.email_enviado_at ? '<br><small class="entregas-pendiente">Email no enviado</small>' : ''}
              ${p.estado === 'pagado' && p.telefono ? (p.whatsapp_enviado_at ? '<br><small class="entregada">WhatsApp ✓</small>'
                : `<br><small class="entregas-pendiente" title="${escapeHtml(p.whatsapp_error || '')}">WhatsApp no enviado</small>`) : ''}</td>
            <td>${p.estado === 'pagado' ? `${p.usadas} / ${p.entradas}` : ''}</td>
            <td class="actions">
              ${p.estado === 'pagado' || p.estado === 'reembolsado'
                ? `<a class="btn-small" href="/entradas/${encodeURIComponent(p.codigo)}" target="_blank">Ver entradas</a>` : ''}
              ${p.estado === 'pagado' && p.email ? `<button class="btn-small" data-accion="reenviar" data-canal="email" data-id="${p.id}">Reenviar email</button>` : ''}
              ${p.estado === 'pagado' && p.telefono ? `<button class="btn-small" data-accion="reenviar" data-canal="whatsapp" data-id="${p.id}">Reenviar WhatsApp</button>` : ''}
            </td>
          </tr>`).join('')}
        </tbody>
      </table></div>
      <p class="import-formato">Las devoluciones de compras por la web se hacen desde el panel de Stripe (Pagos → el pago → Reembolsar).
        Al reembolsar el importe completo, las entradas de ese pedido dejan de valer solas.</p>`;
  } catch (err) {
    cont.innerHTML = `<p>${escapeHtml(err.message)}</p>`;
  }
}

async function clickEntradas(ev) {
  const btn = ev.target.closest('[data-accion]');
  if (!btn) return;
  const accion = btn.dataset.accion;
  const id = Number(btn.dataset.id);

  if (accion === 'refrescar') {
    cargarResumenEntradas();
    cargarInforme(document.getElementById('informeDia').value);
  }

  if (accion === 'toggle-venta') {
    const abrir = !entradasEstado.venta_abierta;
    if (!confirm(abrir ? '¿Abrir la venta de entradas por la web?' : '¿Cerrar la venta por la web? Las entradas ya vendidas siguen valiendo.')) return;
    const fb = document.getElementById('ventaFeedback');
    fb.className = 'feedback';
    try {
      await postAdmin('/api/admin/entradas/venta', { abierta: abrir }, 'PUT');
      await cargarResumenEntradas();
      fb.textContent = abrir ? 'Venta abierta.' : 'Venta cerrada.';
      fb.classList.add('success');
    } catch (err) {
      fb.textContent = err.message;
      fb.classList.add('error');
    }
  }

  if (accion === 'editar-tipo') mostrarFormTipo(entradasEstado.tipos.find((x) => x.id === id));
  if (accion === 'cancelar-tipo') document.getElementById('tipoFormContainer').innerHTML = '';

  if (accion === 'borrar-tipo') {
    if (!confirm('¿Borrar este tipo de entrada?')) return;
    try {
      await fetchJson(`/api/admin/entradas/tipos/${id}`, { method: 'DELETE' });
      cargarResumenEntradas();
    } catch (err) {
      alert(err.message);
    }
  }

  if (accion === 'anular-sorteo') {
    if (!confirm('¿Marcar que el ganador no se presentó? Podrás volver a sortear el premio.')) return;
    try {
      await fetchJson(`/api/admin/entradas/sorteos/${id}/anular`, { method: 'POST' });
      cargarSorteos();
    } catch (err) {
      alert(err.message);
    }
  }

  if (accion === 'reenviar') {
    btn.disabled = true;
    const fb = document.getElementById('pedidosFeedback');
    fb.className = 'feedback';
    try {
      await fetchJson(`/api/admin/entradas/pedidos/${id}/reenviar?canal=${btn.dataset.canal}`, { method: 'POST' });
      fb.textContent = btn.dataset.canal === 'whatsapp' ? 'WhatsApp reenviado.' : 'Email reenviado.';
      fb.classList.add('success');
    } catch (err) {
      fb.textContent = err.message;
      fb.classList.add('error');
    }
    btn.disabled = false;
  }
}
