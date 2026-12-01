const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const jwt = require('jsonwebtoken');
const { Duplex } = require('stream');
const http = require('http');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'clave_pruebas_qa_totocards_2026_no_sensible';

const db = require('../config/db');
const pedidoController = require('../controllers/pedidoController');
const pedidoRoutes = require('../routes/pedidoRoutes');
const wearableRoutes = require('../routes/wearableRoutes');

// Doble de prueba (Stub + Spy) únicamente para aislar el servidor externo Neon/PostgreSQL
function configurarDobleDb({ stockDisponible = 10, estadoProducto = 'DISPONIBLE', previasCompradas = 0 } = {}) {
  const consultasSql = [];
  const mockQuery = async (sql, params = []) => {
    consultasSql.push({ sql: sql.trim(), params });
    if (sql.includes('SELECT id_producto, nombre, stock, precio, estado FROM Productos')) {
      return {
        rows: [{
          id_producto: Number(params[0]),
          nombre: 'Perfect Order - Elite Trainer Box',
          stock: stockDisponible,
          precio: '1250.00',
          estado: estadoProducto
        }]
      };
    }
    if (sql.includes('COALESCE(SUM(dp.cantidad), 0) AS total_comprado')) {
      return { rows: [{ total_comprado: String(previasCompradas) }] };
    }
    if (sql.includes('INSERT INTO Pedidos')) {
      return { rows: [{ id_pedido: 45 }] };
    }
    return { rows: [] };
  };

  db.query = mockQuery;
  db.connect = async () => ({ query: mockQuery, release: () => {} });
  return consultasSql;
}

function crearMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

// ==========================================================
// FASE 2: PRUEBAS UNITARIAS (Válido, Límite e Inválido/Error)
// ==========================================================

test('Unitaria 1 [Caso Válido]: crearPedido procesa orden disponible, aplica COMMIT y devuelve 201', async () => {
  const sqlSpy = configurarDobleDb({ stockDisponible: 15, estadoProducto: 'DISPONIBLE' });
  const req = {
    usuarioLogueado: { id: 7 },
    body: { items: [{ id_producto: 2, cantidad: 1 }], metodo_pago: 'tarjeta' }
  };
  const res = crearMockRes();

  await pedidoController.crearPedido(req, res);

  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(res.body.estado_pedido, 'PAGADO');
  assert.strictEqual(res.body.codigo_orden, 'TCG-0045');
  assert.ok(sqlSpy.some(q => q.sql === 'COMMIT'));
});

test('Unitaria 2 [Caso Límite]: crearPedido acepta exactamente 2 unidades acumuladas en PREVENTA (1 + 1 = 2)', async () => {
  configurarDobleDb({ stockDisponible: 10, estadoProducto: 'PREVENTA', previasCompradas: 1 });
  const req = {
    usuarioLogueado: { id: 7 },
    body: { items: [{ id_producto: 2, cantidad: 1 }], metodo_pago: 'spei' }
  };
  const res = crearMockRes();

  await pedidoController.crearPedido(req, res);

  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(res.body.estado_pedido, 'PENDIENTE');
});

test('Unitaria 3 [Caso Inválido/Error]: crearPedido rechaza superar 2 unidades en PREVENTA (1 + 2 = 3) y hace ROLLBACK', async () => {
  const sqlSpy = configurarDobleDb({ stockDisponible: 10, estadoProducto: 'PREVENTA', previasCompradas: 1 });
  const req = {
    usuarioLogueado: { id: 7 },
    body: { items: [{ id_producto: 2, cantidad: 2 }], metodo_pago: 'tarjeta' }
  };
  const res = crearMockRes();

  await pedidoController.crearPedido(req, res);

  assert.strictEqual(res.statusCode, 400);
  assert.match(res.body.mensaje, /Máximo 2 por cliente/);
  assert.ok(sqlSpy.some(q => q.sql === 'ROLLBACK'));
});

// ==========================================================
// FASE 3: PRUEBAS DE INTEGRACIÓN ENTRE COMPONENTES REALES
// (Router + authMiddleware JWT/RBAC + pedidoController + wearableController)
// ==========================================================

function peticionHttpEnMemoria(app, method, url, body, token) {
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
      resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    };
    app.handle(req, res, (err) => { if (err) reject(err); });
    if (bodyStr) req.push(bodyStr);
    req.push(null);
  });
}

test('Integración 1 [Flujo Correcto]: Checkout con JWT real dispara notificación real hacia módulo Wear OS', async () => {
  configurarDobleDb({ stockDisponible: 20, estadoProducto: 'DISPONIBLE' });
  const app = express();
  app.use(express.json());
  app.use('/api/pedidos', pedidoRoutes);
  app.use('/api/wearable', wearableRoutes);

  await peticionHttpEnMemoria(app, 'GET', '/api/wearable/notificaciones'); // Drenar cola inicial

  const tokenComprador = jwt.sign(
    { id: 10, nombre: 'Tester QA', email: 'qa@test.local', roles: ['Usuario'], permisos: ['realizar_checkout'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const resCompra = await peticionHttpEnMemoria(
    app, 'POST', '/api/pedidos/checkout',
    { items: [{ id_producto: 2, cantidad: 1 }], metodo_pago: 'tarjeta' },
    tokenComprador
  );
  assert.strictEqual(resCompra.status, 201);

  // Sin sesión ni reloj vinculado no debe exponerse la notificación privada del comprador
  const resSinSesion = await peticionHttpEnMemoria(app, 'GET', '/api/wearable/notificaciones');
  assert.strictEqual(resSinSesion.status, 200);
  assert.strictEqual(resSinSesion.body.total, 0);

  // El comprador autenticado sí recibe su notificación real de compra
  const resReloj = await peticionHttpEnMemoria(app, 'GET', '/api/wearable/notificaciones', undefined, tokenComprador);
  assert.strictEqual(resReloj.status, 200);
  assert.strictEqual(resReloj.body.total, 1);
  assert.strictEqual(resReloj.body.notificaciones[0].icono, 'compra');
});

test('Integración 2 [Manejo de Error RBAC]: Administrador es bloqueado (403) por middleware real sin alterar cola Wear OS', async () => {
  configurarDobleDb({ stockDisponible: 20, estadoProducto: 'DISPONIBLE' });
  const app = express();
  app.use(express.json());
  app.use('/api/pedidos', pedidoRoutes);
  app.use('/api/wearable', wearableRoutes);

  await peticionHttpEnMemoria(app, 'GET', '/api/wearable/notificaciones');

  const tokenAdmin = jwt.sign(
    { id: 1, nombre: 'Admin QA', email: 'admin@test.local', roles: ['Administrador'], permisos: ['gestionar_productos'] },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const resBloqueo = await peticionHttpEnMemoria(
    app, 'POST', '/api/pedidos/checkout',
    { items: [{ id_producto: 2, cantidad: 1 }], metodo_pago: 'tarjeta' },
    tokenAdmin
  );
  assert.strictEqual(resBloqueo.status, 403);

  const resReloj = await peticionHttpEnMemoria(app, 'GET', '/api/wearable/notificaciones');
  assert.strictEqual(resReloj.body.total, 0);
});