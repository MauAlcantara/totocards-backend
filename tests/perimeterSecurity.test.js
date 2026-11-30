const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const jwt = require('jsonwebtoken');
const { Duplex } = require('stream');
const http = require('http');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'clave_auditoria_seguridad_totocards_2026';

const db = require('../config/db');
const authRoutes = require('../routes/authRoutes');
const pedidoRoutes = require('../routes/pedidoRoutes');
const productoRoutes = require('../routes/productoRoutes');
const adminRoutes = require('../routes/adminRoutes');
const contactoRoutes = require('../routes/contactoRoutes');

function construirAppAuditoria() {
  const app = express();
  app.use(express.json({ limit: '3mb' }));
  app.use('/api/auth', authRoutes);
  app.use('/api/pedidos', pedidoRoutes);
  app.use('/api/productos', productoRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/contacto', contactoRoutes);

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
// ACTIVIDAD 3 - PRUEBA B: CONTROL DE ACCESO A LA API (401, 403, IDOR 404)
// =========================================================================

test('Prueba B.1 [Sin sesión]: Recurso protegido /api/pedidos/mis-compras sin token responde 401', async () => {
  const app = construirAppAuditoria();
  const res = await peticionHttp(app, 'GET', '/api/pedidos/mis-compras');
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.body.mensaje, 'Acceso denegado. No se encontró una sesión activa.');
});

test('Prueba B.2 [Token inválido/manipulado]: Solicitud con JWT alterado responde 403', async () => {
  const app = construirAppAuditoria();
  const res = await peticionHttp(app, 'GET', '/api/pedidos/mis-compras', undefined, 'token.invalido.manipulado');
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.mensaje, 'Sesión inválida o expirada.');
});

test('Prueba B.3 [Token expirado]: Solicitud con JWT caducado responde 403', async () => {
  const app = construirAppAuditoria();
  const tokenExpirado = jwt.sign(
    { id: 15, nombre: 'Auditor', email: 'auditor@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '-10s' }
  );
  const res = await peticionHttp(app, 'GET', '/api/pedidos/mis-compras', undefined, tokenExpirado);
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.mensaje, 'Sesión inválida o expirada.');
});

test('Prueba B.4 [Aislamiento entre usuarios / Anti-IDOR]: Usuario A (id=10) no puede consultar pedido del Usuario B (id=99)', async () => {
  const app = construirAppAuditoria();
  let parametrosSql = [];
  db.query = async (sql, params) => {
    parametrosSql = params;
    // Simula que el pedido 50 pertenece a otro usuario, por lo que WHERE id_pedido=$1 AND id_usuario=$2 devuelve vacío
    return { rows: [] };
  };

  const tokenUsuarioA = jwt.sign(
    { id: 10, nombre: 'Usuario A', email: 'a@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const res = await peticionHttp(app, 'GET', '/api/pedidos/50', undefined, tokenUsuarioA);
  assert.strictEqual(res.status, 404);
  assert.deepStrictEqual(parametrosSql, [50, 10]);
  assert.strictEqual(res.body.mensaje, 'Pedido no encontrado o no autorizado.');
});

test('Prueba B.5 [Control RBAC Vertical]: Usuario estándar intentando consultar /api/admin/usuarios recibe 403', async () => {
  const app = construirAppAuditoria();
  const tokenUsuarioNormal = jwt.sign(
    { id: 10, nombre: 'Cliente', email: 'cliente@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const res = await peticionHttp(app, 'GET', '/api/admin/usuarios', undefined, tokenUsuarioNormal);
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.mensaje, 'Acceso denegado. No tienes los privilegios necesarios.');
});

// =========================================================================
// ACTIVIDAD 3 - PRUEBA C: VALIDACIÓN DE ENTRADAS Y MANEJO DE ERRORES
// =========================================================================

test('Prueba C.1 [Campos vacíos]: Registro y Contacto rechazan campos vacíos con 400 Bad Request', async () => {
  const app = construirAppAuditoria();

  const resReg = await peticionHttp(app, 'POST', '/api/auth/registro', { nombre: '', email: '', password: '' });
  assert.strictEqual(resReg.status, 400);

  const resCont = await peticionHttp(app, 'POST', '/api/contacto', { nombre: '  ', email: '', mensaje: '' });
  assert.strictEqual(resCont.status, 400);
});

test('Prueba C.2 [Caracteres especiales / XSS / SQLi]: Perfil bloquea payload XSS en avatar y Búsqueda parametriza SQL', async () => {
  const app = construirAppAuditoria();
  const token = jwt.sign(
    { id: 10, nombre: 'Cliente', email: 'cliente@test.local', roles: ['Usuario'], permisos: [] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  // Intento de inyección XSS mediante URI javascript: o etiquetas HTML en el campo avatar
  const resAvatarXss = await peticionHttp(
    app,
    'PUT',
    '/api/auth/actualizar-perfil',
    { nombre: 'Usuario Seguro', avatar: 'javascript:alert(document.cookie)//<script>' },
    token
  );
  assert.strictEqual(resAvatarXss.status, 400);
  assert.match(resAvatarXss.body.mensaje, /Formato de imagen inválido/);

  // Intento de caracteres especiales en buscador: se trunca a 50 chars y se pasa como parámetro $1 seguro
  let sqlEjecutado = '';
  let paramRecibido = [];
  db.query = async (sql, params) => {
    sqlEjecutado = sql;
    paramRecibido = params;
    return { rows: [] };
  };

  const resBusqueda = await peticionHttp(app, 'GET', "/api/productos/buscar?q=%27%20OR%201%3D1--");
  assert.strictEqual(resBusqueda.status, 200);
  assert.ok(sqlEjecutado.includes('WHERE nombre ILIKE $1'));
  assert.strictEqual(paramRecibido[0], "%' OR 1=1--%");
});

test('Prueba C.3 [Formatos incorrectos]: IDs alfanuméricos, correos inválidos y cantidades negativas devuelven 400', async () => {
  const app = construirAppAuditoria();
  const token = jwt.sign(
    { id: 10, nombre: 'Cliente', email: 'cliente@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const resProdId = await peticionHttp(app, 'GET', '/api/productos/abc-invalido');
  assert.strictEqual(resProdId.status, 400);

  const resEmail = await peticionHttp(app, 'POST', '/api/auth/registro', {
    nombre: 'Tester',
    email: 'correo-sin-formato-valido',
    password: 'password123'
  });
  assert.strictEqual(resEmail.status, 400);

  const resCheckoutNeg = await peticionHttp(
    app,
    'POST',
    '/api/pedidos/checkout',
    { items: [{ id_producto: 1, cantidad: -3 }], metodo_pago: 'tarjeta' },
    token
  );
  assert.strictEqual(resCheckoutNeg.status, 400);
});

test('Prueba C.4 [No revelar errores internos ni datos sensibles]: Fallo de BD devuelve 500 genérico sin stack trace', async () => {
  const app = construirAppAuditoria();
  db.query = async () => {
    throw new Error('FATAL: relación "Productos" no existe en postgres://neondb_owner:secret@ep- hidden.neon.tech:5432');
  };

  const res = await peticionHttp(app, 'GET', '/api/productos');
  assert.strictEqual(res.status, 500);
  assert.strictEqual(res.body.mensaje, 'Error interno del servidor al cargar el catálogo.');
  assert.strictEqual(res.body.stack, undefined);
  assert.ok(!JSON.stringify(res.body).includes('neondb_owner'));
});
