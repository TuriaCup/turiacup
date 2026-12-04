-- Venta de entradas y control de acceso. Idempotente: se puede aplicar las veces que haga falta.
-- (El Worker también crea estas tablas solo, con ensureEntradasTables, la primera vez que se usan.)

-- Tipos de entrada que se ponen a la venta (los gestiona el admin). Todas valen para todos los días y las tres
-- instalaciones; lo que limita es el tiempo mínimo entre entradas (ajuste `puerta_minutos`).
CREATE TABLE IF NOT EXISTS entradas_tipos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  descripcion TEXT,
  precio_cents INTEGER NOT NULL,          -- en céntimos: 1000 = 10,00 €
  stock INTEGER,                          -- NULL = sin límite
  activo INTEGER NOT NULL DEFAULT 1,      -- 0 = no se vende
  orden INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Un pedido = una compra. `codigo` es el secreto del enlace /entradas/<codigo>.
-- metodo: stripe (web) | efectivo | tarjeta (venta en puerta) | invitacion (gratis, desde el panel).
CREATE TABLE IF NOT EXISTS entradas_pedidos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  nombre TEXT NOT NULL,
  email TEXT,
  telefono TEXT,                          -- móvil en formato internacional (+34…): ahí se envía el WhatsApp
  total_cents INTEGER NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente', -- pendiente | pagado | caducado | reembolsado
  metodo TEXT NOT NULL DEFAULT 'stripe',
  vendido_por TEXT,                         -- quién vendió en la puerta (para el cuadre de caja)
  instalacion TEXT,                         -- dónde se vendió en la puerta
  nota TEXT,                                -- motivo de una invitación
  stripe_session_id TEXT,
  stripe_payment_intent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  email_enviado_at TEXT,
  whatsapp_enviado_at TEXT,               -- cuándo se mandó por WhatsApp (Twilio)
  whatsapp_error TEXT                     -- último error de WhatsApp, si lo hubo
);
CREATE INDEX IF NOT EXISTS idx_entradas_pedidos_session ON entradas_pedidos(stripe_session_id);
CREATE INDEX IF NOT EXISTS idx_entradas_pedidos_pi ON entradas_pedidos(stripe_payment_intent);
CREATE INDEX IF NOT EXISTS idx_entradas_pedidos_email ON entradas_pedidos(email);

-- Qué se compró en cada pedido (copia del nombre y precio del momento de la compra).
CREATE TABLE IF NOT EXISTS entradas_lineas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id INTEGER NOT NULL REFERENCES entradas_pedidos(id) ON DELETE CASCADE,
  tipo_id INTEGER NOT NULL,                -- 0 en las invitaciones
  nombre TEXT NOT NULL,
  precio_cents INTEGER NOT NULL,
  cantidad INTEGER NOT NULL
);

-- Una fila por entrada (una persona). Se crean cuando el pago se confirma.
CREATE TABLE IF NOT EXISTS entradas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id INTEGER NOT NULL REFERENCES entradas_pedidos(id) ON DELETE CASCADE,
  tipo_id INTEGER NOT NULL,
  tipo_nombre TEXT NOT NULL,
  numero TEXT NOT NULL UNIQUE,            -- 9 cifras, la última de control. El QR lleva «TC-<numero>»
  rifa INTEGER UNIQUE,                    -- número de rifa, correlativo
  anulada INTEGER NOT NULL DEFAULT 0,     -- 1 = reembolsada: ya no deja entrar
  ultima_entrada TEXT,                    -- momento (UTC) de su última entrada: para el tiempo mínimo
  estado_dia TEXT,                        -- día (Madrid) y instalación en la que está dentro; NULL = fuera
  estado_inst TEXT,
  actualizada_at TEXT NOT NULL DEFAULT (datetime('now')), -- para que la lista sin conexión se baje por partes
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_entradas_actualizada ON entradas(actualizada_at);

-- Contadores de gente dentro: una fila por día e instalación. Los actualiza cada escaneo; recalcularDia los
-- rehace desde entradas_accesos cuando llegan escaneos hechos sin conexión o se deshace uno.
CREATE TABLE IF NOT EXISTS entradas_aforo (
  dia TEXT NOT NULL,
  instalacion TEXT NOT NULL,
  dentro INTEGER NOT NULL DEFAULT 0,      -- entradas cuyo último movimiento del día fue entrar aquí
  reentradas INTEGER NOT NULL DEFAULT 0,  -- veces que alguien que estaba dentro aquí volvió a entrar (aquí u otra)
  anon INTEGER NOT NULL DEFAULT 0,        -- salidas contadas con el +1 sin escanear
  entradas INTEGER NOT NULL DEFAULT 0,    -- entradas registradas hoy aquí
  PRIMARY KEY (dia, instalacion)
);

-- Cada escaneo en la puerta. `dia` es la fecha en hora de Madrid; `momento`, UTC ('AAAA-MM-DD HH:MM:SS').
-- `uid` lo pone el móvil en los escaneos hechos sin conexión, para no duplicarlos al subirlos.
CREATE TABLE IF NOT EXISTS entradas_accesos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entrada_id INTEGER NOT NULL REFERENCES entradas(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL DEFAULT 'entrada',   -- entrada | salida
  instalacion TEXT,
  portero TEXT,
  dia TEXT NOT NULL,
  momento TEXT NOT NULL,
  uid TEXT UNIQUE,
  offline INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_entradas_accesos_entrada ON entradas_accesos(entrada_id);
CREATE INDEX IF NOT EXISTS idx_entradas_accesos_dia ON entradas_accesos(dia);

-- Contador de salidas sin escanear (+1 por persona que sale, −1 para corregir).
CREATE TABLE IF NOT EXISTS entradas_salidas_anonimas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instalacion TEXT NOT NULL,
  n INTEGER NOT NULL,
  portero TEXT,
  dia TEXT NOT NULL,
  momento TEXT NOT NULL,
  uid TEXT UNIQUE
);

-- Sorteos de la rifa. `anulado` = el ganador no apareció (no vuelve a participar).
CREATE TABLE IF NOT EXISTS rifa_sorteos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entrada_id INTEGER NOT NULL,
  rifa INTEGER NOT NULL,
  premio TEXT,
  anulado INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
