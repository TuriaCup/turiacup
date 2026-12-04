// PDF de las entradas, escrito a mano (sin librerías): una página por entrada, tamaño A6 (105 × 148 mm),
// con el QR dibujado como rectángulos, el número de 9 cifras, el número de rifa y el nombre del comprador.
// Usa las fuentes estándar de PDF (Helvetica), así que no hay que incrustar ninguna.

import qrcode from '../../public/js/vendor/qrcode.js';

const ANCHO = 297.6; // A6 en puntos
const ALTO = 419.5;

/** Texto → bytes WinAnsi (vale para español: tildes, ñ, €), con los caracteres especiales de PDF escapados. */
function textoPdf(texto) {
  let out = '';
  for (const ch of String(texto)) {
    let c = ch.codePointAt(0);
    if (ch === '€') c = 0x80;
    else if (c > 0xff) c = 0x3f; // «?» para lo que no existe en WinAnsi
    const s = String.fromCharCode(c);
    out += s === '(' || s === ')' || s === '\\' ? `\\${s}` : s;
  }
  return `(${out})`;
}

/** Ancho aproximado de un texto en Helvetica (para centrarlo). */
function anchoTexto(texto, tamano, negrita) {
  let em = 0;
  for (const ch of String(texto)) {
    if (/[0-9]/.test(ch)) em += 0.556;
    else if (ch === ' ') em += 0.278;
    else if (/[.,:;·()|!'iIlj]/.test(ch)) em += 0.29;
    else if (/[A-ZÁÉÍÓÚÑ]/.test(ch)) em += negrita ? 0.72 : 0.68;
    else if (/[mwMW]/.test(ch)) em += 0.86;
    else em += negrita ? 0.6 : 0.53;
  }
  return em * tamano;
}

function centrado(texto, y, tamano, negrita, color = '0.14 0.106 0.07') {
  const x = Math.max(12, (ANCHO - anchoTexto(texto, tamano, negrita)) / 2);
  return `BT ${color} rg /${negrita ? 'F2' : 'F1'} ${tamano} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td ${textoPdf(texto)} Tj ET\n`;
}

function numeroBonito(n) {
  return `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
}

/** Contenido (operadores PDF) de la página de una entrada. */
function paginaEntrada(e, i, total, comprador) {
  let c = '';
  // Banda naranja arriba y marco
  c += '1 0.474 0 rg 0 409.5 297.6 10 re f\n';
  c += '0.925 0.898 0.875 RG 1 w 10 10 277.6 392 re S\n';
  c += centrado('TURIA CUP', 372, 26, true);
  c += centrado(`${e.tipo} · ${i + 1} de ${total}`, 352, 11, false, '0.42 0.376 0.345');

  // QR: se juntan las celdas oscuras seguidas de cada fila en un solo rectángulo
  const qr = qrcode(0, 'M');
  qr.addData(`TC-${e.numero}`);
  qr.make();
  const n = qr.getModuleCount();
  const lado = 190;
  const celda = lado / n;
  const x0 = (ANCHO - lado) / 2;
  const yArriba = 335;
  c += '0 0 0 rg\n';
  for (let r = 0; r < n; r++) {
    let col = 0;
    while (col < n) {
      if (!qr.isDark(r, col)) { col++; continue; }
      const ini = col;
      while (col < n && qr.isDark(r, col)) col++;
      const x = x0 + ini * celda;
      const y = yArriba - (r + 1) * celda;
      c += `${x.toFixed(2)} ${y.toFixed(2)} ${((col - ini) * celda + 0.05).toFixed(2)} ${(celda + 0.05).toFixed(2)} re\n`;
    }
  }
  c += 'f\n';

  c += centrado('Nº DE ENTRADA', 122, 8, true, '0.42 0.376 0.345');
  c += centrado(numeroBonito(e.numero), 100, 22, true);
  if (e.rifa) c += centrado(`Rifa Nº ${String(e.rifa).padStart(4, '0')}`, 80, 11, true, '0.776 0.357 0');
  if (comprador) c += centrado(comprador, 62, 10, false, '0.42 0.376 0.345');
  c += centrado(e.anulada ? 'ANULADA: esta entrada no es válida' : 'Vale para una persona, las tres instalaciones y todos los días.', 36, 7.5, e.anulada, e.anulada ? '0.7 0.15 0.12' : '0.42 0.376 0.345');
  c += centrado('Enséñala en la puerta desde el móvil o impresa. turiacup.com', 25, 7.5, false, '0.42 0.376 0.345');
  return c;
}

/**
 * Genera el PDF. `entradas`: [{ numero, rifa, tipo, anulada }]. Devuelve un Uint8Array.
 * `total` permite poner «2 de 3» aunque el PDF lleve una sola entrada (la de tu hermano).
 */
export function pdfEntradas(entradas, { comprador = '', desde = 0, total = entradas.length } = {}) {
  const objetos = [];
  const add = (cuerpo) => { objetos.push(cuerpo); return objetos.length; };

  const catalogo = add(null);
  const paginas = add(null);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  entradas.forEach((e, i) => {
    const contenido = paginaEntrada(e, desde + i, total, comprador);
    const stream = add(`<< /Length ${contenido.length} >>\nstream\n${contenido}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${paginas} 0 R /MediaBox [0 0 ${ANCHO} ${ALTO}] `
      + `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${stream} 0 R >>`));
  });
  objetos[catalogo - 1] = `<< /Type /Catalog /Pages ${paginas} 0 R >>`;
  objetos[paginas - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let pdf = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objetos.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root ${catalogo} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  // Cada carácter de la cadena es ya un byte (0-255)
  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
  return bytes;
}

export function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
