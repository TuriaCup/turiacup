// Envío de las entradas por WhatsApp a través de Twilio (API oficial de WhatsApp Business).
// Necesita una plantilla aprobada por Meta (TWILIO_PLANTILLA_SID) con tres variables:
//   {{1}} nombre, {{2}} número de entradas, {{3}} enlace a las entradas. Ver README.

function apiBase(env) {
  // TWILIO_API_BASE solo existe para probar en local contra un Twilio simulado.
  return env.TWILIO_API_BASE || 'https://api.twilio.com';
}

export function whatsappConfigurado(env) {
  return Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_WHATSAPP_FROM && env.TWILIO_PLANTILLA_SID);
}

/**
 * Teléfono tal como lo escribe la gente → formato internacional (+34600111222) o null si no vale.
 * Sin prefijo se entiende España (9 cifras empezando por 6, 7, 8 o 9).
 */
export function normalizarTelefono(texto) {
  let t = String(texto || '').trim().replace(/[\s.\-()]/g, '');
  if (!t) return null;
  if (t.startsWith('00')) t = `+${t.slice(2)}`;
  if (/^[6789]\d{8}$/.test(t)) t = `+34${t}`;
  if (/^34[6789]\d{8}$/.test(t)) t = `+${t}`;
  return /^\+[1-9]\d{7,14}$/.test(t) ? t : null;
}

/** Manda el mensaje de la plantilla. Devuelve { ok, error }. */
export async function enviarWhatsapp(env, telefono, variables) {
  if (!whatsappConfigurado(env)) return { ok: false, error: 'WhatsApp no configurado' };
  const to = normalizarTelefono(telefono);
  if (!to) return { ok: false, error: 'Móvil no válido' };

  const cuerpo = new URLSearchParams({
    From: `whatsapp:${env.TWILIO_WHATSAPP_FROM}`,
    To: `whatsapp:${to}`,
    ContentSid: env.TWILIO_PLANTILLA_SID,
    ContentVariables: JSON.stringify(variables),
  });
  try {
    const res = await fetch(`${apiBase(env)}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: cuerpo.toString(),
    });
    if (res.ok) return { ok: true };
    const body = await res.json().catch(() => ({}));
    return { ok: false, error: String(body.message || `Twilio respondió ${res.status}`).slice(0, 200) };
  } catch {
    return { ok: false, error: 'No se ha podido conectar con Twilio' };
  }
}
