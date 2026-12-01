// Middleware de cabeceras de seguridad HTTP y limitación de tasa (Rate Limiting) sin dependencias externas

const cabecerasSeguridad = (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-XSS-Protection', '0');

    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    next();
};

const crearLimitadorTasa = ({
    ventanaMs = 15 * 60 * 1000,
    maxPeticiones = 100,
    mensaje = 'Demasiadas solicitudes desde esta dirección IP. Intenta de nuevo más tarde.'
} = {}) => {
    const registros = new Map();

    // Limpieza periódica de entradas expiradas sin impedir que Node termine en tests
    const timer = setInterval(() => {
        const ahora = Date.now();
        for (const [clave, datos] of registros.entries()) {
            if (ahora >= datos.expiraEn) {
                registros.delete(clave);
            }
        }
    }, Math.max(ventanaMs, 60 * 1000));

    if (typeof timer.unref === 'function') {
        timer.unref();
    }

    return (req, res, next) => {
        const forwarded = req.headers['x-forwarded-for'];
        const ip = (typeof forwarded === 'string' && forwarded.split(',')[0].trim())
            || req.ip
            || req.socket?.remoteAddress
            || 'desconocida';

        const ahora = Date.now();
        let entrada = registros.get(ip);

        if (!entrada || ahora >= entrada.expiraEn) {
            entrada = { conteo: 1, expiraEn: ahora + ventanaMs };
            registros.set(ip, entrada);
            return next();
        }

        entrada.conteo += 1;

        if (entrada.conteo > maxPeticiones) {
            const segundosRestantes = Math.max(1, Math.ceil((entrada.expiraEn - ahora) / 1000));
            res.setHeader('Retry-After', String(segundosRestantes));
            return res.status(429).json({ mensaje });
        }

        return next();
    };
};

// Política estricta de orígenes CORS autorizados (sin comodines abiertos)
const ORIGENES_POR_DEFECTO = [
    'http://localhost:4200',
    'http://localhost:3000',
    'https://totocards-frontend.vercel.app',
    'https://totocards.vercel.app',
    'https://totocards-app.vercel.app'
];

const esOrigenCorsPermitido = (origin, origenesConfigurados = []) => {
    if (!origin) {
        return true;
    }

    const todosLosOrigenes = [...new Set([...ORIGENES_POR_DEFECTO, ...origenesConfigurados])];
    return todosLosOrigenes.includes(origin);
};

module.exports = {
    cabecerasSeguridad,
    crearLimitadorTasa,
    esOrigenCorsPermitido,
    ORIGENES_POR_DEFECTO
};
