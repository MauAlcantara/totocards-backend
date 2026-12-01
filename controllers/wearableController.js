// Controlador de Telemetría y Notificaciones para Wear OS / Dispositivos Inteligentes

// Estado global y reactivo de telemetría entre Wear OS (Emulador/Físico) y Frontend Web
let estadoGlobal = {
    conectado: false,
    usuarioVinculadoId: null,
    dispositivo: 'Sin dispositivo vinculado',
    modelo: 'Wear OS',
    protocolo: 'Bridge HTTP / 10.0.2.2',
    bpm: 0,
    bateria: null,
    modo: 'DESCONECTADO',
    latenciaMs: 0,
    pulsoBasal: 70,
    ultimaLectura: null
};

// Cola de notificaciones pendientes para Wear OS (Práctica 4) con límite FIFO anti-DoS
const MAX_COLA_NOTIFICACIONES = 50;
let colaNotificaciones = [];

const agregarNotificacionACola = (notificacion) => {
    if (colaNotificaciones.length >= MAX_COLA_NOTIFICACIONES) {
        colaNotificaciones.shift();
    }
    colaNotificaciones.push(notificacion);
};

// Recibir telemetría desde el emulador de Wear OS (POST /api/wearable/telemetria)
const recibirTelemetria = (req, res) => {
    const { bpm, bateria, modo, dispositivo, latenciaMs } = req.body;

    if (bpm !== undefined) {
        const bpmNum = parseInt(bpm, 10);
        if (!isNaN(bpmNum) && bpmNum >= 30 && bpmNum <= 240) {
            estadoGlobal.bpm = bpmNum;
        }
    }

    if (bateria !== undefined) {
        const batNum = parseInt(bateria, 10);
        if (!isNaN(batNum) && batNum >= 0 && batNum <= 100) {
            estadoGlobal.bateria = batNum;
        }
    }

    if (modo) estadoGlobal.modo = String(modo).trim();
    if (dispositivo) estadoGlobal.dispositivo = String(dispositivo).trim();
    if (latenciaMs) estadoGlobal.latenciaMs = Number(latenciaMs);

    estadoGlobal.conectado = true;
    estadoGlobal.ultimaLectura = new Date().toISOString();

    // Detección automática de pico crítico para generar alerta háptica (Pág. 15 del reporte)
    if (estadoGlobal.bpm > 95) {
        const yaExisteAlerta = colaNotificaciones.some(n => n.icono === 'corazon' && (Date.now() - n.id < 5000));
        if (!yaExisteAlerta) {
            agregarNotificacionACola({
                id: Date.now(),
                idUsuario: estadoGlobal.usuarioVinculadoId || null,
                titulo: '¡Alerta de Pulso!',
                mensaje: `Pico de ${estadoGlobal.bpm} BPM alcanzado`,
                icono: 'corazon',
                vibrar: true,
                timestamp: new Date().toISOString()
            });
        }
    }

    res.status(200).json({
        mensaje: 'Telemetría registrada correctamente',
        conectado: true,
        estado: estadoGlobal
    });
};

// Consultar telemetría actual (GET /api/wearable/telemetria)
const obtenerTelemetria = (req, res) => {
    const ultimaTs = estadoGlobal.ultimaLectura ? new Date(estadoGlobal.ultimaLectura).getTime() : 0;
    const emuladorActivo = Boolean(ultimaTs && (Date.now() - ultimaTs <= 12000));

    // Si el usuario autenticado está consultando un emulador activo aún sin dueño asignado, vincularlo automáticamente
    if (req.usuarioLogueado && emuladorActivo && !estadoGlobal.usuarioVinculadoId) {
        estadoGlobal.usuarioVinculadoId = req.usuarioLogueado.id;
    }

    res.status(200).json({
        ...estadoGlobal,
        emuladorActivo,
        conectado: Boolean(estadoGlobal.conectado && emuladorActivo),
        bpm: emuladorActivo ? estadoGlobal.bpm : 0
    });
};

// Probar vibración háptica en el reloj (POST /api/wearable/vibrar)
const probarVibracion = (req, res) => {
    if (req.usuarioLogueado && estadoGlobal.conectado && !estadoGlobal.usuarioVinculadoId) {
        estadoGlobal.usuarioVinculadoId = req.usuarioLogueado.id;
    }

    const nuevaAlerta = {
        id: Date.now(),
        idUsuario: req.usuarioLogueado ? req.usuarioLogueado.id : null,
        titulo: 'Prueba Háptica',
        mensaje: 'Vibración detonada desde TotoCards Web',
        icono: 'vibracion',
        vibrar: true,
        timestamp: new Date().toISOString()
    };
    agregarNotificacionACola(nuevaAlerta);

    res.status(200).json({
        mensaje: 'Señal de vibración enviada al smartwatch',
        notificacion: nuevaAlerta
    });
};

// Enmascarar datos sensibles (tarjetas, CVV, tokens, contraseñas) para proteger notificaciones en pantalla (SW-01)
const enmascararDatosSensibles = (texto) => {
    if (!texto) return '';
    return String(texto)
        // Enmascarar posibles números de tarjeta de 12 a 19 dígitos (con o sin espacios/guiones)
        .replace(/\b(?:\d[ -]*?){12,19}\b/g, '****-****')
        // Enmascarar tokens Bearer o JWT
        .replace(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, '[TOKEN_OCULTO]')
        // Enmascarar claves/contraseñas explícitas
        .replace(/(password|clave|cvv|pin)\s*[:=]\s*\S+/gi, '$1: [PROTEGIDO]');
};

// Enviar notificación al smartwatch (POST /api/wearable/notificacion) - Práctica 4 y SW-01
const enviarNotificacion = (req, res) => {
    const { titulo, mensaje, icono, vibrar, pantallaBloqueada } = req.body;

    if (!titulo || !mensaje) {
        return res.status(400).json({ mensaje: 'Título y mensaje son requeridos para la notificación.' });
    }

    const tituloLimpio = enmascararDatosSensibles(titulo).trim().slice(0, 30);
    const mensajeLimpio = enmascararDatosSensibles(mensaje).trim().slice(0, 45);
    const mensajePrivado = '🔒 Contenido oculto en pantalla bloqueada';

    const notificacion = {
        id: Date.now(),
        idUsuario: req.usuarioLogueado ? req.usuarioLogueado.id : null,
        titulo: pantallaBloqueada ? 'Notificación Privada' : tituloLimpio,
        mensaje: pantallaBloqueada ? mensajePrivado : mensajeLimpio,
        mensajePrivado,
        icono: icono || 'alerta',
        vibrar: vibrar !== undefined ? Boolean(vibrar) : true,
        timestamp: new Date().toISOString()
    };

    agregarNotificacionACola(notificacion);

    res.status(201).json({
        mensaje: 'Notificación encolada para Wear OS',
        notificacion
    });
};

// Obtener y consumir notificaciones pendientes desde el Wear OS (GET /api/wearable/notificaciones)
const consumirNotificaciones = (req, res) => {
    const idUsuarioSolicitante = req.usuarioLogueado ? req.usuarioLogueado.id : null;

    let pendientes;
    if (idUsuarioSolicitante !== null) {
        pendientes = colaNotificaciones.filter(n => !n.idUsuario || n.idUsuario === idUsuarioSolicitante);
        colaNotificaciones = colaNotificaciones.filter(n => n.idUsuario && n.idUsuario !== idUsuarioSolicitante);
    } else {
        // Sin JWT (ej. emulador Wear OS): jamás exponer ni borrar notificaciones privadas de usuarios no vinculados
        const idVinculado = estadoGlobal.conectado ? estadoGlobal.usuarioVinculadoId : null;
        if (idVinculado !== null) {
            pendientes = colaNotificaciones.filter(n => !n.idUsuario || n.idUsuario === idVinculado);
            colaNotificaciones = colaNotificaciones.filter(n => n.idUsuario && n.idUsuario !== idVinculado);
        } else {
            pendientes = colaNotificaciones.filter(n => !n.idUsuario);
            colaNotificaciones = colaNotificaciones.filter(n => Boolean(n.idUsuario));
        }
    }

    res.status(200).json({
        total: pendientes.length,
        notificaciones: pendientes
    });
};

// Calibrar pulso basal (POST /api/wearable/calibrar) - SW-05 Validación de integridad
const recalibrarPulsoBasal = (req, res) => {
    const { pulsoBasal } = req.body || {};

    if (pulsoBasal !== undefined && pulsoBasal !== null) {
        const num = Number(pulsoBasal);
        if (isNaN(num) || num < 40 || num > 180) {
            return res.status(400).json({
                mensaje: 'Valor de pulso basal fuera de rango fisiológico permitido (40 - 180 BPM).'
            });
        }
        estadoGlobal.pulsoBasal = Math.round(num);
    } else {
        estadoGlobal.pulsoBasal = estadoGlobal.bpm >= 40 && estadoGlobal.bpm <= 180 ? estadoGlobal.bpm : 70;
    }

    res.status(200).json({
        mensaje: 'Pulso basal recalibrado',
        pulsoBasal: estadoGlobal.pulsoBasal
    });
};

// Desvincular / Vincular dispositivo (POST /api/wearable/estado)
const cambiarEstadoConexion = (req, res) => {
    const { conectado } = req.body;
    const nuevoEstado = Boolean(conectado);

    // Vincular dispositivo requiere sesión activa para asociar el reloj al usuario correcto
    if (nuevoEstado && !req.usuarioLogueado) {
        return res.status(401).json({ mensaje: 'Debes iniciar sesión para vincular un dispositivo wearable.' });
    }

    estadoGlobal.conectado = nuevoEstado;

    if (!nuevoEstado) {
        const idADesvincular = estadoGlobal.usuarioVinculadoId || (req.usuarioLogueado ? req.usuarioLogueado.id : null);
        if (idADesvincular) {
            colaNotificaciones = colaNotificaciones.filter(n => n.idUsuario !== idADesvincular);
        }
        estadoGlobal.usuarioVinculadoId = null;
        estadoGlobal.bpm = 0;
        estadoGlobal.bateria = null;
        estadoGlobal.modo = 'DESCONECTADO';
        estadoGlobal.ultimaLectura = null;
    } else {
        estadoGlobal.usuarioVinculadoId = req.usuarioLogueado.id;
        if (!estadoGlobal.ultimaLectura) {
            estadoGlobal.bpm = 0;
            estadoGlobal.modo = 'ESPERANDO EMULADOR';
        }
    }

    res.status(200).json({
        mensaje: nuevoEstado ? 'Dispositivo vinculado' : 'Dispositivo desvinculado',
        estado: estadoGlobal
    });
};

// Encolar notificación directamente desde otros controladores (ej. pedidoController al comprar)
const encolarNotificacionParaUsuario = (idUsuario, notif) => {
    if (idUsuario && estadoGlobal.conectado && !estadoGlobal.usuarioVinculadoId) {
        estadoGlobal.usuarioVinculadoId = idUsuario;
    }

    const tituloConciso = enmascararDatosSensibles(notif.titulo || 'Alerta').trim().slice(0, 30);
    const mensajeCondensado = enmascararDatosSensibles(notif.mensaje || '').trim().slice(0, 45);

    agregarNotificacionACola({
        id: Date.now(),
        idUsuario: idUsuario || null,
        titulo: tituloConciso,
        mensaje: mensajeCondensado,
        mensajePrivado: '🔒 Compra confirmada · Desbloquea para ver',
        icono: notif.icono || 'compra',
        vibrar: notif.vibrar !== undefined ? Boolean(notif.vibrar) : true,
        timestamp: new Date().toISOString()
    });
};

module.exports = {
    recibirTelemetria,
    obtenerTelemetria,
    probarVibracion,
    enviarNotificacion,
    consumirNotificaciones,
    recalibrarPulsoBasal,
    cambiarEstadoConexion,
    encolarNotificacionParaUsuario,
    enmascararDatosSensibles
};
