const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const jwt = require('jsonwebtoken');
const { Duplex } = require('stream');
const http = require('http');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'clave_auditoria_hardening_totocards_2026';

const db = require('../config/db');
const { cabecerasSeguridad, crearLimitadorTasa, esOrigenCorsPermitido } = require('../middlewares/securityMiddleware');
const pedidoRoutes = require('../routes/pedidoRoutes');
const adminRoutes = require('../routes/adminRoutes');
const wearableRoutes = require('../routes/wearableRoutes');
const wearableController = require('../controllers/wearableController');

function peticion(app, method, url, { body, token, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const bodyStr = body !== undefined ? JSON.stringify(body) : '';
    const socket = new Duplex({ read() {}, write(c, e, cb) { cb(); } });
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = {
      host: 'localhost:3000',
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(bodyStr)),
      ...headers
    };
    if (token) req.headers['authorization'] = `Bearer ${token}`;

    const res = new http.ServerResponse(req);
    const chunks = [];
    res.write = (c) => { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; };
    res.end = (c) => {
      if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
      const raw = Buffer.concat(chunks).toString('utf8');
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        body: raw ? JSON.parse(raw) : null
      });
    };
    app.handle(req, res, (err) => { if (err) reject(err); });
    if (bodyStr) req.push(bodyStr);
    req.push(null);
  });
}

test('Hardening 1: Cabeceras HTTP defensivas presentes y sin X-Powered-By', async () => {
  const app = express();
  app.disable('x-powered-by');
  app.use(cabecerasSeguridad);
  app.get('/ping', (req, res) => res.json({ ok: true }));

  const res = await peticion(app, 'GET', '/ping', {
    headers: { 'x-forwarded-proto': 'https' }
  });

  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers['x-powered-by'], undefined);
  assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
  assert.strictEqual(res.headers['x-frame-options'], 'DENY');
  assert.strictEqual(res.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.ok(String(res.headers['strict-transport-security']).includes('max-age=31536000'));
});

test('Hardening 2: Rate limiter bloquea exceso de solicitudes con 429 y Retry-After', async () => {
  const app = express();
  const limitador = crearLimitadorTasa({ ventanaMs: 60_000, maxPeticiones: 2 });
  app.get('/recurso', limitador, (req, res) => res.json({ ok: true }));

  const headers = { 'x-forwarded-for': '203.0.113.10' };
  const r1 = await peticion(app, 'GET', '/recurso', { headers });
  const r2 = await peticion(app, 'GET', '/recurso', { headers });
  const r3 = await peticion(app, 'GET', '/recurso', { headers });

  assert.strictEqual(r1.status, 200);
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r3.status, 429);
  assert.ok(Number(r3.headers['retry-after']) >= 1);
});

test('Hardening 3: CORS estricto bloquea clones en Vercel y acepta ALLOWED_ORIGINS', () => {
  assert.strictEqual(esOrigenCorsPermitido('https://totocards-frontend.vercel.app'), true);
  assert.strictEqual(esOrigenCorsPermitido('https://totocards-phishing.vercel.app'), false);
  assert.strictEqual(
    esOrigenCorsPermitido('https://preview-oficial.totocards.mx', ['https://preview-oficial.totocards.mx']),
    true
  );
});

test('Hardening 4: Checkout bloquea bypass de 50 unidades con ítems duplicados y valida metodo_pago', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/pedidos', pedidoRoutes);

  const token = jwt.sign(
    { id: 10, nombre: 'Cliente', email: 'c@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  // Intento de bypass enviando dos veces el mismo producto sumando 55 unidades (> 50)
  const resBypass = await peticion(app, 'POST', '/api/pedidos/checkout', {
    token,
    body: {
      items: [
        { id_producto: 1, cantidad: 30 },
        { id_producto: 1, cantidad: 25 }
      ],
      metodo_pago: 'tarjeta'
    }
  });
  assert.strictEqual(resBypass.status, 400);
  assert.match(resBypass.body.mensaje, /más de 50 unidades/);

  // Intento de método de pago inventado
  const resMetodoInvalido = await peticion(app, 'POST', '/api/pedidos/checkout', {
    token,
    body: {
      items: [{ id_producto: 1, cantidad: 1 }],
      metodo_pago: 'gratis'
    }
  });
  assert.strictEqual(resMetodoInvalido.status, 400);
  assert.match(resMetodoInvalido.body.mensaje, /Método de pago inválido/);
});

test('Hardening 5: Admin valida imagen_url contra XSS, impide auto-eliminación y valida ID de mensajes', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);

  const tokenAdmin = jwt.sign(
    { id: 1, nombre: 'Admin', email: 'admin@test.local', roles: ['Administrador'], permisos: ['ver_dashboard', 'gestionar_productos'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  // Bloquear javascript: en imagen_url de producto
  const resProdXss = await peticion(app, 'POST', '/api/admin/productos', {
    token: tokenAdmin,
    body: {
      nombre: 'Charizard Test',
      precio: 500,
      stock: 5,
      imagen_url: 'javascript:alert(1)'
    }
  });
  assert.strictEqual(resProdXss.status, 400);

  // Impedir auto-eliminación de administrador
  const resAutoDelete = await peticion(app, 'DELETE', '/api/admin/usuarios/1', { token: tokenAdmin });
  assert.strictEqual(resAutoDelete.status, 400);

  // Impedir auto-deshabilitación de administrador
  const resAutoDisable = await peticion(app, 'PUT', '/api/admin/usuarios/1/estado', {
    token: tokenAdmin,
    body: { activo: false }
  });
  assert.strictEqual(resAutoDisable.status, 400);

  // Rechazar ID no numérico en marcarLeido
  const resMsgIdInvalido = await peticion(app, 'PUT', '/api/admin/mensajes/no-numero/leido', { token: tokenAdmin });
  assert.strictEqual(resMsgIdInvalido.status, 400);

  // Rechazar creación de usuario sin contraseña válida
  const resCrearInvalido = await peticion(app, 'POST', '/api/admin/usuarios', {
    token: tokenAdmin,
    body: { nombre: 'A', email: 'invalido', password: '' }
  });
  assert.strictEqual(resCrearInvalido.status, 400);
});

test('Hardening 6: Wearable exige sesión en acciones web, no filtra notificaciones privadas y limita cola FIFO', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/wearable', wearableRoutes);

  // Sin JWT deben responder 401
  const resVibrar = await peticion(app, 'POST', '/api/wearable/vibrar');
  const resNotif = await peticion(app, 'POST', '/api/wearable/notificacion', { body: { titulo: 'X', mensaje: 'Y' } });
  const resCalibrar = await peticion(app, 'POST', '/api/wearable/calibrar', { body: { pulsoBasal: 70 } });
  const resVincular = await peticion(app, 'POST', '/api/wearable/estado', { body: { conectado: true } });

  assert.strictEqual(resVibrar.status, 401);
  assert.strictEqual(resNotif.status, 401);
  assert.strictEqual(resCalibrar.status, 401);
  assert.strictEqual(resVincular.status, 401);

  // Desconectar estado previo y encolar 60 notificaciones privadas para usuario 77
  await peticion(app, 'POST', '/api/wearable/estado', { body: { conectado: false } });
  for (let i = 1; i <= 60; i++) {
    wearableController.encolarNotificacionParaUsuario(77, {
      titulo: `Orden ${i}`,
      mensaje: `Total $${i * 10}`
    });
  }

  // Un atacante sin sesión NO debe ver ni borrar las notificaciones privadas del usuario 77
  const resAtacante = await peticion(app, 'GET', '/api/wearable/notificaciones');
  assert.strictEqual(resAtacante.status, 200);
  assert.strictEqual(resAtacante.body.total, 0);

  // El usuario 77 autenticado recibe máximo 50 (límite FIFO anti-DoS)
  const token77 = jwt.sign(
    { id: 77, nombre: 'Coleccionista', email: 'c77@test.local', roles: ['Usuario'], permisos: [] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
  const resPropietario = await peticion(app, 'GET', '/api/wearable/notificaciones', { token: token77 });
  assert.strictEqual(resPropietario.status, 200);
  assert.strictEqual(resPropietario.body.total, 50);
  assert.strictEqual(resPropietario.body.notificaciones[0].titulo, 'Orden 11');
});

test('Hardening 7: Emulador Wear OS activo recibe vibración y notificación de compra del usuario vinculado', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/wearable', wearableRoutes);

  const tokenUsuario = jwt.sign(
    { id: 55, nombre: 'Ash', email: 'ash@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  // 1. Limpiar estado y encender emulador (transmite telemetría sin JWT)
  await peticion(app, 'POST', '/api/wearable/estado', { body: { conectado: false } });
  const resTel = await peticion(app, 'POST', '/api/wearable/telemetria', {
    body: { bpm: 80, bateria: 98, modo: 'MODO APERTURA', dispositivo: 'Wear OS Emulator' }
  });
  assert.strictEqual(resTel.status, 200);

  // 2. Usuario web consulta telemetría / vincula, dispara vibración y realiza una compra
  await peticion(app, 'GET', '/api/wearable/telemetria', { token: tokenUsuario });
  const resVib = await peticion(app, 'POST', '/api/wearable/vibrar', { token: tokenUsuario });
  assert.strictEqual(resVib.status, 200);

  wearableController.encolarNotificacionParaUsuario(55, {
    titulo: '¡Compra Exitosa!',
    mensaje: 'Pedido #TCG-0100 - $950.00',
    icono: 'compra',
    vibrar: true
  });

  // 3. El emulador consulta /notificaciones (sin JWT) y recibe ambas alertas de su usuario vinculado
  const resWatch = await peticion(app, 'GET', '/api/wearable/notificaciones');
  assert.strictEqual(resWatch.status, 200);
  assert.strictEqual(resWatch.body.total, 2);
  assert.strictEqual(resWatch.body.notificaciones[0].icono, 'vibracion');
  assert.strictEqual(resWatch.body.notificaciones[1].icono, 'compra');
});
