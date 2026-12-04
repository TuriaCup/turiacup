// Página /entradas/<codigo>: confirma el pago y enseña las entradas con su QR.
// También /e/<numero>-<firma>: UNA sola entrada (la que alguien reenvía a otra persona).

document.getElementById('year').textContent = new Date().getFullYear();

const contenido = document.getElementById('contenido');
const codigo = (location.pathname.match(/^\/entradas\/([A-Za-z0-9]+)/) || [])[1]
  || new URLSearchParams(location.search).get('c') || '';
const tokenSuelta = (location.pathname.match(/^\/e\/([0-9A-Za-z_-]+)/) || [])[1] || '';
let intentos = 0;

function euros(cents) {
  return `${(cents / 100).toFixed(2).replace('.', ',')} €`;
}

function qrSvg(texto) {
  const qr = qrcode(0, 'M');
  qr.addData(texto);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}

async function cargarSuelta() {
  let e;
  try {
    e = await fetchJson(`/api/entradas/entrada/${encodeURIComponent(tokenSuelta)}`);
  } catch (err) {
    contenido.innerHTML = `<p class="empty-state">${escapeHtml(err.message)}</p>`;
    return;
  }
  contenido.innerHTML = `
    <div class="pedido-cabecera">
      <h1 class="entradas-titulo">${e.anulada ? 'Entrada anulada' : 'Tu entrada'}</h1>
      <p>${e.anulada ? 'Esta entrada ya no es válida.' : `Entrada para la Turia Cup (compra de ${escapeHtml(e.nombre)}).
        Enseña el QR en la puerta desde el móvil o impreso. Vale para una persona, las tres instalaciones y todos los días.`}</p>
      ${e.anulada ? '' : `<div class="guardar-entradas no-print">
        <a class="btn btn-primary" href="/e/${encodeURIComponent(e.enlace)}.pdf" target="_blank" rel="noopener">📄 Descargar PDF</a>
        <button class="btn btn-ghost" id="guardarBtn" type="button">📲 Guardar como imagen</button>
      </div>`}
    </div>
    <div class="lista-entradas">${ticketHtml(e, e.posicion - 1, e.total, false)}</div>`;
  const g = document.getElementById('guardarBtn');
  if (g) g.addEventListener('click', () => guardarImagen([e], { nombre: e.nombre }));
}

function ticketHtml(e, i, total, conAcciones) {
  const enlace = `${location.origin}/e/${e.enlace}`;
  return `
    <div class="entrada-ticket ${e.anulada ? 'anulada' : ''}">
      <div class="ticket-cabecera">
        <img src="/img/brand/logo-lockup-black.png" alt="Turia Cup">
        <span>${i + 1} / ${total}</span>
      </div>
      <div class="ticket-tipo">${escapeHtml(e.tipo)}</div>
      <div class="ticket-qr">${e.anulada ? '<div class="ticket-anulada">ANULADA</div>' : qrSvg(`TC-${e.numero}`)}</div>
      <div class="ticket-numero"><small>Nº de entrada</small>${escapeHtml(numeroBonito(e.numero))}</div>
      ${e.rifa ? `<div class="ticket-rifa">Rifa Nº ${String(e.rifa).padStart(4, '0')}</div>` : ''}
      ${conAcciones && !e.anulada && e.enlace ? `<div class="ticket-acciones no-print">
        <a class="btn-mini" href="https://wa.me/?text=${encodeURIComponent(`Tu entrada para la Turia Cup: ${enlace}`)}" target="_blank" rel="noopener">💬 Enviar esta entrada</a>
        <a class="btn-mini" href="/e/${encodeURIComponent(e.enlace)}.pdf" target="_blank" rel="noopener">📄 PDF</a>
      </div>` : ''}
    </div>`;
}

async function cargar() {
  if (tokenSuelta) return cargarSuelta();
  if (!codigo) {
    contenido.innerHTML = '<p class="empty-state">Enlace no válido.</p>';
    return;
  }
  let pedido;
  try {
    pedido = await fetchJson(`/api/entradas/pedido/${encodeURIComponent(codigo)}`);
  } catch (err) {
    contenido.innerHTML = `<p class="empty-state">${escapeHtml(err.message)}</p>`;
    return;
  }

  if (pedido.estado === 'pendiente') {
    intentos++;
    if (intentos <= 20) {
      contenido.innerHTML = `
        <div class="proximamente">
          <h2>Confirmando tu pago…</h2>
          <p>Un momento, estamos esperando la confirmación del banco.</p>
        </div>`;
      setTimeout(cargar, intentos < 5 ? 1500 : 3000);
    } else {
      contenido.innerHTML = `
        <div class="proximamente">
          <h2>Pago pendiente</h2>
          <p>Todavía no nos consta el pago. Si has pagado, en unos minutos te llegará el email con las entradas.
          Si no te llega, escríbenos a <a href="mailto:info@turiacup.com">info@turiacup.com</a> indicando la
          referencia <strong>${escapeHtml(pedido.referencia)}</strong>.</p>
        </div>`;
    }
    return;
  }

  if (pedido.estado === 'caducado') {
    contenido.innerHTML = `
      <div class="proximamente">
        <h2>Pago no completado</h2>
        <p>Este pedido no llegó a pagarse, así que no se te ha cobrado nada.
        <a href="/entradas.html">Volver a comprar entradas</a>.</p>
      </div>`;
    return;
  }

  const reembolsado = pedido.estado === 'reembolsado';
  const invitacion = pedido.metodo === 'invitacion';
  const validas = pedido.entradas.filter((e) => !e.anulada);
  contenido.innerHTML = `
    <div class="pedido-cabecera">
      <h1 class="entradas-titulo">${reembolsado ? 'Pedido reembolsado' : invitacion ? '¡Tu invitación!' : '¡Tus entradas!'}</h1>
      <p>${reembolsado
        ? 'Este pedido se ha reembolsado y sus entradas ya no son válidas.'
        : `${escapeHtml(pedido.nombre)}, enseña cada QR en la puerta (desde el móvil o impreso). Cada uno es para una persona
           y vale para las tres instalaciones y todos los días del torneo. Puedes salir y volver a entrar.`}</p>
      <p class="pedido-resumen">
        ${pedido.lineas.map((l) => `${l.cantidad} × ${escapeHtml(l.nombre)}`).join(' · ')}
        ${pedido.total_cents ? `· Total ${euros(pedido.total_cents)}` : ''} · Ref. ${escapeHtml(pedido.referencia)}
      </p>
      ${reembolsado ? '' : `
        <div class="guardar-entradas no-print">
          <a class="btn btn-primary" href="/entradas/${encodeURIComponent(codigo)}.pdf" target="_blank" rel="noopener">📄 Descargar PDF</a>
          <button class="btn btn-ghost" id="guardarBtn" type="button">📲 Guardar como imagen</button>
          <a class="btn btn-whatsapp" id="whatsappBtn" target="_blank" rel="noopener">Enviármelas por WhatsApp</a>
          <button class="btn btn-ghost" id="imprimirBtn" type="button">Imprimir</button>
        </div>
        ${pedido.email || pedido.telefono ? `<p class="aviso-spam no-print">Te hemos enviado este enlace${
          pedido.email ? ` por email a <strong>${escapeHtml(pedido.email)}</strong>` : ''}${
          pedido.email && pedido.telefono ? ' y' : ''}${
          pedido.telefono ? ` por WhatsApp al <strong>${escapeHtml(pedido.telefono)}</strong>` : ''}.
          Si no ves el email, mira en la carpeta de spam o correo no deseado.</p>` : ''}`}
    </div>
    ${pedido.entradas.length > 1 && !reembolsado ? `<p class="aviso-reenviar no-print">¿Alguna es para otra persona?
      Pulsa <strong>«Enviar esta entrada»</strong> debajo de su QR: le llega solo la suya.</p>` : ''}
    <div class="lista-entradas">
      ${pedido.entradas.map((e, i) => ticketHtml(e, i, pedido.entradas.length, true)).join('')}
    </div>`;

  if (reembolsado) return;
  const texto = `Mis entradas para la Turia Cup: ${location.origin}/entradas/${codigo}`;
  document.getElementById('whatsappBtn').href = `https://wa.me/?text=${encodeURIComponent(texto)}`;
  document.getElementById('imprimirBtn').addEventListener('click', () => window.print());
  document.getElementById('guardarBtn').addEventListener('click', () => guardarImagen(validas, pedido));
}

function numeroBonito(n) {
  return `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
}

/** Una imagen PNG con todas las entradas, para la galería de fotos del móvil (se ve sin internet). */
async function guardarImagen(entradas, pedido) {
  const ancho = 600;
  const alto = 760;
  const lienzo = document.createElement('canvas');
  lienzo.width = ancho;
  lienzo.height = alto * entradas.length;
  const c = lienzo.getContext('2d');
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, lienzo.width, lienzo.height);
  entradas.forEach((e, i) => {
    const y0 = i * alto;
    c.fillStyle = '#ff7900';
    c.fillRect(0, y0, ancho, 14);
    c.fillStyle = '#241b12';
    c.textAlign = 'center';
    c.font = 'bold 34px Arial, sans-serif';
    c.fillText('TURIA CUP', ancho / 2, y0 + 70);
    c.font = '24px Arial, sans-serif';
    c.fillText(`${e.tipo} · ${i + 1} / ${entradas.length}`, ancho / 2, y0 + 108);
    const qr = qrcode(0, 'M');
    qr.addData(`TC-${e.numero}`);
    qr.make();
    const n = qr.getModuleCount();
    const lado = 420;
    const celda = Math.floor(lado / (n + 4));
    const x0 = (ancho - celda * n) / 2;
    const yq = y0 + 140 + (lado - celda * n) / 2;
    for (let r = 0; r < n; r++) {
      for (let col = 0; col < n; col++) {
        if (qr.isDark(r, col)) c.fillRect(x0 + col * celda, yq + r * celda, celda, celda);
      }
    }
    c.font = 'bold 40px "Courier New", monospace';
    c.fillText(numeroBonito(e.numero), ancho / 2, y0 + 620);
    c.font = '22px Arial, sans-serif';
    c.fillStyle = '#6b6058';
    c.fillText(`Nº de entrada${e.rifa ? ` · Rifa Nº ${String(e.rifa).padStart(4, '0')}` : ''}`, ancho / 2, y0 + 656);
    c.fillText(pedido.nombre, ancho / 2, y0 + 692);
    c.strokeStyle = '#ece5df';
    c.setLineDash([8, 8]);
    if (i < entradas.length - 1) {
      c.beginPath(); c.moveTo(20, y0 + alto - 2); c.lineTo(ancho - 20, y0 + alto - 2); c.stroke();
    }
  });
  const blob = await new Promise((ok) => lienzo.toBlob(ok, 'image/png'));
  const fichero = new File([blob], 'entradas-turia-cup.png', { type: 'image/png' });
  // En el móvil, el menú de compartir deja «Guardar imagen» o mandarla por WhatsApp. Si no hay, se descarga.
  if (navigator.canShare && navigator.canShare({ files: [fichero] })) {
    try {
      await navigator.share({ files: [fichero], title: 'Entradas Turia Cup' });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'entradas-turia-cup.png';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

cargar();
