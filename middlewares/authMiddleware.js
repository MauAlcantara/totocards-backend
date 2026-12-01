const jwt = require('jsonwebtoken');
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
    throw new Error('FATAL: La variable de entorno JWT_SECRET no está configurada.');
}

const protegerRuta = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = (typeof authHeader === 'string' && authHeader.startsWith('Bearer '))
        ? authHeader.slice(7).trim()
        : null;

    if (!token) {
        return res.status(401).json({ mensaje: 'Acceso denegado. No se encontró una sesión activa.' });
    }

    try {
        const verificado = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
        req.usuarioLogueado = verificado;
        next();
    } catch (error) {
        return res.status(403).json({ mensaje: 'Sesión inválida o expirada.' });
    }
};

const requerirPermiso = (permisoRequerido) => {
    return (req, res, next) => {
        const { permisos } = req.usuarioLogueado;
        
        if (!permisos || !permisos.includes(permisoRequerido)) {
            return res.status(403).json({ mensaje: 'Acceso denegado. No tienes los privilegios necesarios.' });
        }
        next();
    };
};

module.exports = { protegerRuta, requerirPermiso };