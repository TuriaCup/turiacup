import { jsonResponse } from './lib/http.js';
import {
  requireAdmin, handleLogin, handleLogout, handleMe, isAdminRequest, handlePuertaLogin, handlePuertaLogout,
} from './lib/auth.js';
import { handleInscripcion } from './routes/inscripcion.js';
import {
  handleListEquipos,
  handleGetEquipo,
  handleGetJugador,
  handleClasificacion,
  handlePartidos,
  handleGetPartido,
  handleAviso,
  handleApp,
  handleDirecto,
} from './routes/public.js';
import {
  handleGetDirecto,
  handleIniciarPartido,
  handleAnadirEvento,
  handleBorrarEvento,
  handleFinalizarPartido,
  handleReiniciarPartido,
} from './routes/directo.js';
import {
  handleGetPlantillaPublica,
  handleGuardarPlantillaPublica,
} from './routes/plantilla.js';
import { handleCompartido } from './routes/compartidos.js';
import {
  handleGetTiposEntrada,
  handleComprarEntradas,
  handleGetPedidoPublico,
  handleStripeWebhook,
  handleAdminResumenEntradas,
  handleAdminVentaEntradas,
  handleAdminCrearTipo,
  handleAdminActualizarTipo,
  handleAdminBorrarTipo,
  handleAdminListPedidos,
  handleAdminReenviarEmail,
  handleAdminAjustesPuerta,
  handleAdminAhora,
  handleAdminInvitacion,
  handleAdminSorteo,
  handleAdminListSorteos,
  handleAdminAnularSorteo,
  handleAdminInforme,
  handleRecuperarEntradas,
  handlePagoSimulado,
  handlePdfPedido,
  handleGetEntradaSuelta,
  handlePdfEntradaSuelta,
} from './routes/entradas.js';
import {
  handlePuertaMe,
  handleValidar,
  handleDeshacer,
  handleListaOffline,
  handleSincronizar,
  handleBuscar,
  handleVentaPuerta,
  handleCorregirEmailVenta,
  handleSalidaAnonima,
  handleOcupacion,
} from './routes/puerta.js';
import {
  handleImportarEquipos,
  handleGetAjustes,
  handleUpdateAjustes,
  handleGetAviso,
  handleUpdateAviso,
  handleListEntregas,
  handleGenerarEnlaces,
  handleListHistorial,
  handleGetHistorial,
  handleGetPlantillaActual,
  handleCreateEquipo,
  handleSetProfesional,
  handleUpdateEquipo,
  handleDeleteEquipo,
  handleListJugadoresAdmin,
  handleUploadPlantilla,
  handleUpdateJugador,
  handleDeleteJugador,
  handleCreatePartido,
  handleUpdatePartido,
  handleDeletePartido,
  handleResultadoPartido,
} from './routes/admin.js';

/**
 * Las páginas de /plantilla/:slug y /entradas/:codigo no existen como fichero, así que el Worker
 * sirve la página HTML que toca (y si el binding de assets fallara, redirige con ?c=<código>).
 */
async function servirPaginaConCodigo(request, env, fichero, slug) {
  const destino = new URL(fichero, request.url);

  try {
    if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      let res = await env.ASSETS.fetch(new Request(destino, { method: 'GET' }));

      // Los assets pueden contestar con una redirección a la versión sin `.html`.
      // Hay que seguirla aquí dentro: si se la devolvemos al navegador, se va a esa otra
      // dirección y pierde el código del enlace (/plantilla/<slug>, /entradas/<codigo>).
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('Location');
        if (location) {
          res = await env.ASSETS.fetch(new Request(new URL(location, request.url), { method: 'GET' }));
        }
      }

      if (res.ok) {
        return new Response(res.body, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex' },
        });
      }
    }
  } catch {
    // seguimos con la redirección de abajo
  }

  // Último recurso: mandamos el navegador a la página con el código en la dirección.
  destino.searchParams.set('c', slug);
  return Response.redirect(destino.toString(), 302);
}

function matchPath(pattern, pathname) {
  const patternParts = pattern.split('/').filter(Boolean);
  const pathParts = pathname.split('/').filter(Boolean);
  if (patternParts.length !== pathParts.length) return null;

  const params = {};
  for (let i = 0; i < patternParts.length; i++) {
    const pp = patternParts[i];
    if (pp.startsWith(':')) {
      params[pp.slice(1)] = pathParts[i];
    } else if (pp !== pathParts[i]) {
      return null;
    }
  }
  return params;
}

async function routeAdmin(request, env, pathname, method) {
  const unauthorized = await requireAdmin(request, env);
  if (unauthorized) return unauthorized;

  let params;

  if (pathname === '/api/admin/ajustes') {
    if (method === 'GET') return handleGetAjustes(request, env);
    if (method === 'PUT') return handleUpdateAjustes(request, env);
  }

  if (pathname === '/api/admin/aviso') {
    if (method === 'GET') return handleGetAviso(request, env);
    if (method === 'PUT') return handleUpdateAviso(request, env);
  }

  if (pathname === '/api/admin/entregas' && method === 'GET') return handleListEntregas(request, env);
  if (pathname === '/api/admin/entregas/enlaces' && method === 'POST') return handleGenerarEnlaces(request, env);

  if (pathname === '/api/admin/entradas' && method === 'GET') return handleAdminResumenEntradas(request, env);
  if (pathname === '/api/admin/entradas/venta' && method === 'PUT') return handleAdminVentaEntradas(request, env);
  if (pathname === '/api/admin/entradas/tipos' && method === 'POST') return handleAdminCrearTipo(request, env);
  if (pathname === '/api/admin/entradas/pedidos' && method === 'GET') return handleAdminListPedidos(request, env);
  if (pathname === '/api/admin/entradas/ahora' && method === 'GET') return handleAdminAhora(request, env);
  if (pathname === '/api/admin/entradas/puerta' && method === 'PUT') return handleAdminAjustesPuerta(request, env);
  if (pathname === '/api/admin/entradas/invitaciones' && method === 'POST') return handleAdminInvitacion(request, env);
  if (pathname === '/api/admin/entradas/informe' && method === 'GET') return handleAdminInforme(request, env);
  if (pathname === '/api/admin/entradas/sorteos') {
    if (method === 'GET') return handleAdminListSorteos(request, env);
    if (method === 'POST') return handleAdminSorteo(request, env);
  }

  params = matchPath('/api/admin/entradas/sorteos/:id/anular', pathname);
  if (params && method === 'POST') return handleAdminAnularSorteo(request, env, params.id);

  params = matchPath('/api/admin/entradas/tipos/:id', pathname);
  if (params) {
    if (method === 'PUT') return handleAdminActualizarTipo(request, env, params.id);
    if (method === 'DELETE') return handleAdminBorrarTipo(request, env, params.id);
  }

  params = matchPath('/api/admin/entradas/pedidos/:id/reenviar', pathname);
  if (params && method === 'POST') return handleAdminReenviarEmail(request, env, params.id);

  params = matchPath('/api/admin/entregas/historial/:id', pathname);
  if (params && method === 'GET') return handleGetHistorial(request, env, params.id);

  params = matchPath('/api/admin/equipos/:id/profesional', pathname);
  if (params && method === 'PUT') return handleSetProfesional(request, env, params.id);

  params = matchPath('/api/admin/equipos/:id/historial', pathname);
  if (params && method === 'GET') return handleListHistorial(request, env, params.id);

  params = matchPath('/api/admin/equipos/:id/plantilla-actual', pathname);
  if (params && method === 'GET') return handleGetPlantillaActual(request, env, params.id);

  if (pathname === '/api/admin/equipos' && method === 'POST') return handleCreateEquipo(request, env);
  if (pathname === '/api/admin/equipos/importar' && method === 'POST') return handleImportarEquipos(request, env);

  params = matchPath('/api/admin/equipos/:id', pathname);
  if (params) {
    if (method === 'PUT') return handleUpdateEquipo(request, env, params.id);
    if (method === 'DELETE') return handleDeleteEquipo(request, env, params.id);
  }

  params = matchPath('/api/admin/equipos/:id/jugadores', pathname);
  if (params && method === 'GET') return handleListJugadoresAdmin(request, env, params.id);

  params = matchPath('/api/admin/equipos/:id/plantilla', pathname);
  if (params && method === 'POST') return handleUploadPlantilla(request, env, params.id);

  params = matchPath('/api/admin/jugadores/:id', pathname);
  if (params) {
    if (method === 'PUT') return handleUpdateJugador(request, env, params.id);
    if (method === 'DELETE') return handleDeleteJugador(request, env, params.id);
  }

  if (pathname === '/api/admin/partidos' && method === 'POST') return handleCreatePartido(request, env);

  params = matchPath('/api/admin/partidos/:id', pathname);
  if (params) {
    if (method === 'PUT') return handleUpdatePartido(request, env, params.id);
    if (method === 'DELETE') return handleDeletePartido(request, env, params.id);
  }

  params = matchPath('/api/admin/partidos/:id/resultado', pathname);
  if (params && method === 'PUT') return handleResultadoPartido(request, env, params.id);

  params = matchPath('/api/admin/partidos/:id/directo', pathname);
  if (params && method === 'GET') return handleGetDirecto(request, env, params.id);

  params = matchPath('/api/admin/partidos/:id/iniciar', pathname);
  if (params && method === 'POST') return handleIniciarPartido(request, env, params.id);

  params = matchPath('/api/admin/partidos/:id/eventos', pathname);
  if (params && method === 'POST') return handleAnadirEvento(request, env, params.id);

  params = matchPath('/api/admin/partidos/:id/eventos/:eventId', pathname);
  if (params && method === 'DELETE') return handleBorrarEvento(request, env, params.id, params.eventId);

  params = matchPath('/api/admin/partidos/:id/reiniciar', pathname);
  if (params && method === 'POST') return handleReiniciarPartido(request, env, params.id);

  params = matchPath('/api/admin/partidos/:id/finalizar', pathname);
  if (params && method === 'POST') return handleFinalizarPartido(request, env, params.id);

  return jsonResponse({ error: 'No encontrado.' }, 404);
}

// Caché en el borde de Cloudflare para las rutas públicas: la misma respuesta se reparte durante 15 s a todos los
// que pidan lo mismo, sin volver a leer la base de datos (plan gratuito de D1: 5 millones de filas leídas al día).
// Solo se guarda lo publicado y nunca para el admin, que necesita ver al momento lo que acaba de cambiar.
const CACHE_SEGUNDOS = 15;
async function conCache(request, env, ctx, producir) {
  if (request.method !== 'GET' || await isAdminRequest(request, env)) return producir();
  const cache = caches.default;
  const clave = new Request(request.url, { method: 'GET' });
  const guardada = await cache.match(clave);
  if (guardada) return guardada;
  const res = await producir();
  if (res.status === 200) {
    const cuerpo = await res.clone().json().catch(() => null);
    if (cuerpo && cuerpo.publicado === true) {
      const copia = new Response(JSON.stringify(cuerpo), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${CACHE_SEGUNDOS}` },
      });
      ctx.waitUntil(cache.put(clave, copia));
    }
  }
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const { method } = request;

    try {
      if (pathname === '/api/inscripcion' && method === 'POST') return handleInscripcion(request, env);

      const c = (producir) => conCache(request, env, ctx, producir);
      if (pathname === '/api/equipos' && method === 'GET') return c(() => handleListEquipos(request, env));
      if (pathname === '/api/clasificacion' && method === 'GET') return c(() => handleClasificacion(request, env));
      if (pathname === '/api/partidos' && method === 'GET') return c(() => handlePartidos(request, env));
      if (pathname === '/api/aviso' && method === 'GET') return c(() => handleAviso(request, env));
      if (pathname === '/api/app' && method === 'GET') return c(() => handleApp(request, env));
      if (pathname === '/api/directo' && method === 'GET') return c(() => handleDirecto(request, env));

      let params = matchPath('/api/equipos/:id', pathname);
      if (params && method === 'GET') return c(() => handleGetEquipo(request, env, params.id));

      params = matchPath('/api/partidos/:id', pathname);
      if (params && method === 'GET') return c(() => handleGetPartido(request, env, params.id));

      params = matchPath('/api/jugadores/:id', pathname);
      if (params && method === 'GET') return c(() => handleGetJugador(request, env, params.id));

      params = matchPath('/api/plantilla/:slug', pathname);
      if (params) {
        if (method === 'GET') return handleGetPlantillaPublica(request, env, params.slug);
        if (method === 'PUT') return handleGuardarPlantillaPublica(request, env, params.slug);
      }

      params = matchPath('/plantilla/:slug', pathname);
      if (params && method === 'GET') return servirPaginaConCodigo(request, env, '/subir-plantilla.html', params.slug);

      if (pathname === '/api/entradas/tipos' && method === 'GET') return c(() => handleGetTiposEntrada(request, env));
      if (pathname === '/api/entradas/recuperar' && method === 'POST') return handleRecuperarEntradas(request, env);
      if (pathname === '/api/entradas/comprar' && method === 'POST') return handleComprarEntradas(request, env);
      if (pathname === '/api/stripe/webhook' && method === 'POST') return handleStripeWebhook(request, env);

      // PDFs y entrada suelta (antes de /entradas/:codigo, que si no se quedaría con «XXXX.pdf»)
      let pdf = /^\/entradas\/([A-Z0-9]{20})\.pdf$/.exec(pathname);
      if (pdf && method === 'GET') return handlePdfPedido(request, env, pdf[1]);
      pdf = /^\/e\/([0-9A-Za-z_-]+)\.pdf$/.exec(pathname);
      if (pdf && method === 'GET') return handlePdfEntradaSuelta(request, env, pdf[1]);
      params = matchPath('/e/:token', pathname);
      if (params && method === 'GET') return servirPaginaConCodigo(request, env, '/mis-entradas.html', params.token);
      params = matchPath('/api/entradas/entrada/:token', pathname);
      if (params && method === 'GET') return handleGetEntradaSuelta(request, env, params.token);

      params = matchPath('/api/entradas/pedido/:codigo', pathname);
      if (params && method === 'GET') return handleGetPedidoPublico(request, env, params.codigo);

      params = matchPath('/pago-simulado/:codigo', pathname);
      if (params && (method === 'GET' || method === 'POST')) return handlePagoSimulado(request, env, params.codigo);

      params = matchPath('/entradas/:codigo', pathname);
      if (params && method === 'GET') return servirPaginaConCodigo(request, env, '/mis-entradas.html', params.codigo);

      params = matchPath('/c/:codigo', pathname);
      if (params && method === 'GET') return handleCompartido(request, env, params.codigo);

      if (pathname.startsWith('/api/puerta/')) {
        if (pathname === '/api/puerta/login' && method === 'POST') return handlePuertaLogin(request, env);
        if (pathname === '/api/puerta/logout' && method === 'POST') return handlePuertaLogout(request);
        if (pathname === '/api/puerta/me' && method === 'GET') return handlePuertaMe(request, env);
        if (pathname === '/api/puerta/validar' && method === 'POST') return handleValidar(request, env);
        if (pathname === '/api/puerta/deshacer' && method === 'POST') return handleDeshacer(request, env);
        if (pathname === '/api/puerta/offline' && method === 'GET') return handleListaOffline(request, env);
        if (pathname === '/api/puerta/sincronizar' && method === 'POST') return handleSincronizar(request, env);
        if (pathname === '/api/puerta/buscar' && method === 'GET') return handleBuscar(request, env);
        if (pathname === '/api/puerta/venta' && method === 'POST') return handleVentaPuerta(request, env);
        if (pathname === '/api/puerta/salida' && method === 'POST') return handleSalidaAnonima(request, env);
        if (pathname === '/api/puerta/ocupacion' && method === 'GET') return handleOcupacion(request, env);
        params = matchPath('/api/puerta/venta/:id/email', pathname);
        if (params && method === 'PUT') return handleCorregirEmailVenta(request, env, params.id);
        return jsonResponse({ error: 'No encontrado.' }, 404);
      }

      if (pathname === '/api/admin/login' && method === 'POST') return handleLogin(request, env);
      if (pathname === '/api/admin/logout' && method === 'POST') return handleLogout(request);
      if (pathname === '/api/admin/me' && method === 'GET') return handleMe(request, env);

      if (pathname.startsWith('/api/admin/')) return routeAdmin(request, env, pathname, method);

      return new Response('Not found', { status: 404 });
    } catch (err) {
      return jsonResponse({ error: 'Error interno del servidor.' }, 500);
    }
  },
};
