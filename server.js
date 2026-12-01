const express = require('express');
const cors = require('cors');
require('dotenv').config();
const productoRoutes = require('./routes/productoRoutes');
const authRoutes = require('./routes/authRoutes');
const pedidoRoutes = require('./routes/pedidoRoutes');
const adminRoutes = require('./routes/adminRoutes');
const contactoRoutes = require('./routes/contactoRoutes');
const wearableRoutes = require('./routes/wearableRoutes');
const db = require('./config/db');
const s3Routes = require('./routes/s3Routes');
const {
    cabecerasSeguridad,
    crearLimitadorTasa,
    esOrigenCorsPermitido
} = require('./middlewares/securityMiddleware');

const app = express();

// Ocultar tecnología del servidor y confiar en proxy inverso (Render) para IP real
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Cabeceras defensivas HTTP
app.use(cabecerasSeguridad);

// Configuración estricta de CORS (solo dominios exactos autorizados + ALLOWED_ORIGINS)
const origenesConfigurados = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean)
    : [];

const corsOptions = {
    origin: (origin, callback) => {
        if (esOrigenCorsPermitido(origin, origenesConfigurados)) {
            callback(null, true);
        } else {
            console.warn(`[CORS] Origen bloqueado por política de seguridad: ${origin}`);
            callback(null, false);
        }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    optionsSuccessStatus: 200
};

app.use(cors(corsOptions));

app.use(express.json({ limit: '3mb' }));

// Limitadores de tasa por endpoint para mitigar fuerza bruta, spam y DoS
const limitadorAuth = crearLimitadorTasa({
    ventanaMs: 15 * 60 * 1000,
    maxPeticiones: 20,
    mensaje: 'Demasiados intentos de autenticación. Espera unos minutos antes de reintentar.'
});

const limitadorContacto = crearLimitadorTasa({
    ventanaMs: 15 * 60 * 1000,
    maxPeticiones: 10,
    mensaje: 'Has enviado demasiados mensajes en poco tiempo. Intenta nuevamente más tarde.'
});

const limitadorWearable = crearLimitadorTasa({
    ventanaMs: 60 * 1000,
    maxPeticiones: 180,
    mensaje: 'Límite de solicitudes de telemetría excedido.'
});

app.use('/api/productos', productoRoutes);
app.use('/api/auth/login', limitadorAuth);
app.use('/api/auth/registro', limitadorAuth);
app.use('/api/auth', authRoutes);
app.use('/api/pedidos', pedidoRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/contacto', limitadorContacto, contactoRoutes);
app.use('/api/wearable', limitadorWearable, wearableRoutes);
app.use('/api/s3', s3Routes);

// Ruta de prueba
app.get('/', (req, res) => {
    res.send('¡El backend de TotoCards está funcionando a la perfección!');
});

// Middleware centralizado de manejo de errores (sin filtrar detalles internos en 500)
app.use((err, req, res, next) => {
    console.error('⚠️ [Error Handler]:', err.message);
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ mensaje: 'El cuerpo de la solicitud no es un JSON válido.' });
    }
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ mensaje: 'El tamaño de la solicitud supera el límite permitido.' });
    }
    if (err.message && err.message.includes('CORS')) {
        return res.status(403).json({ mensaje: 'Origen no autorizado por política CORS.' });
    }
    const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
    const mensaje = status < 500
        ? (err.message || 'Solicitud inválida.')
        : 'Error interno del servidor en TotoCards.';
    res.status(status).json({ mensaje });
});

// Iniciar el servidor
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`🚀 Servidor de TotoCards corriendo en el puerto ${PORT}`);
});