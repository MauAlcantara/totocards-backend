const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { Duplex } = require('stream');
const http = require('http');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'clave_auditoria_smartwatch_totocards_2026';

const wearableRoutes = require('../routes/wearableRoutes');
const wearableController = require('../controllers/wearableController');
const pedidoRoutes = require('../routes/pedidoRoutes');
const adminRoutes = require('../routes/adminRoutes');
const db = require('../config/db');

function construirAppSmartwatch() {
  const app = express();
  app.use(express.json({ limit: '3mb' }));
  app.use('/api/wearable', wearableRoutes);
  app.use('/api/pedidos', pedidoRoutes);
  app.use('/api/admin', adminRoutes);
  app.use((err, req, res, next) => {
    res.status(err.status || 500).json({
      mensaje: err.message || 'Error interno del servidor en TotoCards.'
    });
  });
  return app;
}

function peticionHttp(app, method, url, body, token) {
  return new Promise((resolve, reject) => {
    const bodyStr = body !== undefined ? JSON.stringify(body) : '';
    const socket = new Duplex({ read() {}, write(c, e, cb) { cb(); } });
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = {
      'host': 'localhost:3000',
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(bodyStr))
    };
    if (token) req.headers['authorization'] = `Bearer ${token}`;

    const res = new http.ServerResponse(req);
    const chunks = [];
    res.write = (c) => { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; };
    res.end = (c) => {
      if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
      const raw = Buffer.concat(chunks).toString('utf8');
      resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null });
    };
    app.handle(req, res, (err) => { if (err) reject(err); });
    if (bodyStr) req.push(bodyStr);
    req.push(null);
  });
}

// =========================================================================
// PRUEBAS ESPECÍFICAS DE PLATAFORMA A: SMARTWATCH (SW-01 A SW-05)
// =========================================================================

test('SW-01 [Privacidad de notificaciones]: Oculta datos sensibles en pantalla bloqueada y enmascara tarjetas/tokens', async () => {
  const app = construirAppSmartwatch();
  const tokenUsuario = jwt.sign(
    { id: 10, nombre: 'Auditor SW', email: 'sw@test.local', roles: ['Usuario'], permisos: [] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  // Drenar cola previa
  await peticionHttp(app, 'GET', '/api/wearable/notificaciones', undefined, tokenUsuario);

  // 1. Enviar notificación con datos sensibles ficticios (tarjeta y PIN) con reloj bloqueado
  const resBloqueada = await peticionHttp(app, 'POST', '/api/wearable/notificacion', {
    titulo: 'Pago con Tarjeta',
    mensaje: 'Cargo a 4532 0158 7741 9982 pin: 9841',
    pantallaBloqueada: true
  }, tokenUsuario);
  assert.strictEqual(resBloqueada.status, 201);
  assert.strictEqual(resBloqueada.body.notificacion.titulo, 'Notificación Privada');
  assert.strictEqual(resBloqueada.body.notificacion.mensaje, '🔒 Contenido oculto en pantalla bloqueada');
  assert.ok(!resBloqueada.body.notificacion.mensaje.includes('4532'));
  assert.ok(!resBloqueada.body.notificacion.mensaje.includes('9841'));

  // 2. Enviar notificación con reloj desbloqueado: debe enmascarar números de tarjeta y claves
  const resEnmascarada = await peticionHttp(app, 'POST', '/api/wearable/notificacion', {
    titulo: 'Compra aprobada',
    mensaje: 'Tarjeta 4532-0158-7741-9982 cvv: 123',
    pantallaBloqueada: false
  }, tokenUsuario);
  assert.strictEqual(resEnmascarada.status, 201);
  assert.ok(resEnmascarada.body.notificacion.mensaje.includes('****-****'));
  assert.ok(resEnmascarada.body.notificacion.mensaje.includes('[PROTEGIDO]'));
  assert.ok(!resEnmascarada.body.notificacion.mensaje.includes('4532-0158'));

  // Limpiar notificaciones de prueba del usuario 10
  await peticionHttp(app, 'GET', '/api/wearable/notificaciones', undefined, tokenUsuario);
});

test('SW-02 [Permisos de sensores]: Revocar permiso BODY_SENSORS bloquea la función afectada y explica el motivo en Wear OS', () => {
  const rutaMainDart = path.resolve(__dirname, '../../wearable_app/lib/main.dart');
  const rutaManifest = path.resolve(__dirname, '../../wearable_app/android/app/src/main/AndroidManifest.xml');

  const codigoDart = fs.readFileSync(rutaMainDart, 'utf8');
  const codigoManifest = fs.readFileSync(rutaManifest, 'utf8');

  // Verificar declaración de permiso BODY_SENSORS en AndroidManifest.xml
  assert.ok(codigoManifest.includes('android.permission.BODY_SENSORS'), 'El manifiesto debe declarar BODY_SENSORS');

  // Verificar que al revocar _permisoSensorConcedido se bloquea _transmitirTelemetria y se explica el motivo
  assert.ok(codigoDart.includes('if (!_permisoSensorConcedido)'), 'Debe validar el estado del permiso antes de leer/transmitir');
  assert.ok(
    codigoDart.includes('Permiso BODY_SENSORS revocado. Lectura biométrica bloqueada.'),
    'Debe explicar al usuario el motivo del bloqueo cuando se revoca el permiso'
  );
});

test('SW-03 [Vinculación]: Desconectar el teléfono limpia la telemetría y evita exponer notificaciones a otro usuario', async () => {
  const app = construirAppSmartwatch();

  // Drenar cola previa
  await peticionHttp(app, 'GET', '/api/wearable/notificaciones');

  // Simular telemetría activa
  await peticionHttp(app, 'POST', '/api/wearable/telemetria', {
    bpm: 88,
    bateria: 95,
    modo: 'MODO APERTURA',
    dispositivo: 'Wear OS Emulator'
  });

  // Desconectar dispositivo desde el teléfono/web
  const resDesconexion = await peticionHttp(app, 'POST', '/api/wearable/estado', { conectado: false });
  assert.strictEqual(resDesconexion.status, 200);
  assert.strictEqual(resDesconexion.body.estado.conectado, false);
  assert.strictEqual(resDesconexion.body.estado.bpm, 0);
  assert.strictEqual(resDesconexion.body.estado.bateria, null);
  assert.strictEqual(resDesconexion.body.estado.modo, 'DESCONECTADO');

  // Encolar notificación privada para el Usuario A (id = 10)
  wearableController.encolarNotificacionParaUsuario(10, {
    titulo: '¡Compra Exitosa!',
    mensaje: 'Pedido #TCG-0099 - $1250.00'
  });

  // El Usuario B (id = 25) consulta notificaciones con su token: no debe recibir las del Usuario A
  const tokenUsuarioB = jwt.sign(
    { id: 25, nombre: 'Usuario B', email: 'b@test.local', roles: ['Usuario'], permisos: [] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
  const resNotifUsuarioB = await peticionHttp(app, 'GET', '/api/wearable/notificaciones', undefined, tokenUsuarioB);
  assert.strictEqual(resNotifUsuarioB.status, 200);
  assert.strictEqual(resNotifUsuarioB.body.total, 0, 'No debe exponer notificaciones de otro usuario');

  // Limpiar notificación del Usuario A
  const tokenUsuarioA = jwt.sign(
    { id: 10, nombre: 'Usuario A', email: 'a@test.local', roles: ['Usuario'], permisos: [] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
  const resNotifUsuarioA = await peticionHttp(app, 'GET', '/api/wearable/notificaciones', undefined, tokenUsuarioA);
  assert.strictEqual(resNotifUsuarioA.body.total, 1);
});

test('SW-04 [Acceso físico]: Reloj bloqueado protege la pantalla y rechaza modificación de controles táctiles', () => {
  const rutaMainDart = path.resolve(__dirname, '../../wearable_app/lib/main.dart');
  const codigoDart = fs.readFileSync(rutaMainDart, 'utf8');

  assert.ok(codigoDart.includes('_relojBloqueado'), 'El smartwatch debe gestionar el estado de bloqueo físico');
  assert.ok(
    codigoDart.includes('Acceso denegado: desbloquea el reloj primero.'),
    'Debe bloquear controles táctiles e informar al usuario cuando el reloj está bloqueado'
  );
  assert.ok(
    codigoDart.includes('PANTALLA BLOQUEADA'),
    'Debe ocultar el valor numérico de BPM en pantalla bloqueada'
  );
});

test('SW-05 [Sincronización]: Modificar pulso basal en el teléfono valida integridad fisiológica y actualiza el reloj', async () => {
  const app = construirAppSmartwatch();
  const tokenUsuario = jwt.sign(
    { id: 10, nombre: 'Auditor SW', email: 'sw@test.local', roles: ['Usuario'], permisos: [] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  // 1. Sincronización válida desde el teléfono (72 BPM)
  const resValida = await peticionHttp(app, 'POST', '/api/wearable/calibrar', { pulsoBasal: 72 }, tokenUsuario);
  assert.strictEqual(resValida.status, 200);
  assert.strictEqual(resValida.body.pulsoBasal, 72);

  // 2. Intento de inyección de pulso basal corrupto/fuera de rango (-50 BPM y 999 BPM)
  const resInvalidaNeg = await peticionHttp(app, 'POST', '/api/wearable/calibrar', { pulsoBasal: -50 }, tokenUsuario);
  assert.strictEqual(resInvalidaNeg.status, 400);

  const resInvalidaAlta = await peticionHttp(app, 'POST', '/api/wearable/calibrar', { pulsoBasal: 999 }, tokenUsuario);
  assert.strictEqual(resInvalidaAlta.status, 400);

  // 3. Verificar que el reloj conserva el valor íntegro (72 BPM) y no fue corrompido
  const resEstado = await peticionHttp(app, 'GET', '/api/wearable/telemetria');
  assert.strictEqual(resEstado.status, 200);
  assert.strictEqual(resEstado.body.pulsoBasal, 72);
});

// =========================================================================
// FASE 3 Y FASE 4: AUTENTICACIÓN, COMUNICACIÓN TLS Y ALMACENAMIENTO SEGURO
// =========================================================================

test('Fase 3 [Autenticación y Autorización]: Bloqueo sin sesión (401), Anti-IDOR (404) y RBAC (403)', async () => {
  const app = construirAppSmartwatch();

  // Escenario 1: Sin iniciar sesión
  const resSinSesion = await peticionHttp(app, 'GET', '/api/pedidos/mis-compras');
  assert.strictEqual(resSinSesion.status, 401);

  // Escenario 2: Consultar pedido de otro usuario (Anti-IDOR)
  db.query = async () => ({ rows: [] });
  const tokenUserA = jwt.sign(
    { id: 10, nombre: 'User A', email: 'a@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
  const resIdor = await peticionHttp(app, 'GET', '/api/pedidos/88', undefined, tokenUserA);
  assert.strictEqual(resIdor.status, 404);

  // Escenario 3: Ejecutar operación administrativa sin privilegios
  const resRbac = await peticionHttp(app, 'GET', '/api/admin/usuarios', undefined, tokenUserA);
  assert.strictEqual(resRbac.status, 403);

  // Escenario 4: Reutilizar token expirado tras cierre/vencimiento de sesión
  const tokenExpirado = jwt.sign(
    { id: 10, nombre: 'User A', email: 'a@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '-5s' }
  );
  const resReuso = await peticionHttp(app, 'GET', '/api/pedidos/mis-compras', undefined, tokenExpirado);
  assert.strictEqual(resReuso.status, 403);
});

test('Fase 4 [Comunicación y Almacenamiento]: Configuración TLS/HTTPS, Network Security Config y cero secretos hardcodeados', () => {
  const rutaNetConfig = path.resolve(
    __dirname,
    '../../wearable_app/android/app/src/main/res/xml/network_security_config.xml'
  );
  const rutaMainDart = path.resolve(__dirname, '../../wearable_app/lib/main.dart');
  const rutaWearableService = path.resolve(
    __dirname,
    '../../Frontend/totocards-app/src/app/services/wearable.service.ts'
  );

  const xmlNetConfig = fs.readFileSync(rutaNetConfig, 'utf8');
  const codigoDart = fs.readFileSync(rutaMainDart, 'utf8');
  const codigoTs = fs.readFileSync(rutaWearableService, 'utf8');

  // 1. Verificar prohibición global de tráfico en texto plano en dominios remotos
  assert.ok(xmlNetConfig.includes('<base-config cleartextTrafficPermitted="false" />'));
  assert.ok(codigoDart.includes('https://totocards-backend.onrender.com/api/wearable'));

  // 2. Verificar que no existan llaves privadas, contraseñas o JWT_SECRET hardcodeados en el cliente
  assert.ok(!codigoDart.includes('JWT_SECRET'));
  assert.ok(!codigoDart.includes('postgres://'));
  assert.ok(!codigoTs.includes('JWT_SECRET'));

  // 3. Verificar limpieza de estado y localStorage al cerrar sesión en WearableService
  assert.ok(codigoTs.includes('limpiarEstadoPorCierreSesion'));
  assert.ok(codigoTs.includes('localStorage.removeItem(this.STORAGE_MODO_KEY)'));
});
