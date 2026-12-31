// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GatewayI18nKey } from "./en.js";

export const es: Record<GatewayI18nKey, string> = {
  "oauth.callback.headingSuccess": "Inicio de sesión recibido",
  "oauth.callback.headingCancelled": "Inicio de sesión cancelado",
  "oauth.callback.headingError": "El inicio de sesión no terminó",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "Puedes cerrar esta página y volver a Omnesis.",
  "oauth.callback.error.access_denied": "No se ha conectado nada.",
  "oauth.callback.error.invalid_request":
    "El proveedor OAuth rechazó la solicitud por estar mal formada.",
  "oauth.callback.error.invalid_client":
    "Las credenciales del cliente OAuth están mal configuradas.",
  "oauth.callback.error.invalid_grant": "Se rechazó la concesión de autorización.",
  "oauth.callback.error.unauthorized_client":
    "El cliente OAuth no está autorizado para este tipo de concesión.",
  "oauth.callback.error.unsupported_response_type":
    "El proveedor OAuth no admite el tipo de respuesta solicitado.",
  "oauth.callback.error.invalid_scope": "El proveedor OAuth rechazó los permisos solicitados.",
  "oauth.callback.error.server_error": "El proveedor OAuth devolvió un error interno.",
  "oauth.callback.error.temporarily_unavailable":
    "El proveedor OAuth no está disponible temporalmente.",
  "oauth.callback.error.generic":
    "El proveedor OAuth devolvió un error. Vuelve a intentarlo desde la app Omnesis.",
  "oauth.callback.missingState":
    "Esta página se abrió sin un inicio de sesión. Empiézalo desde Omnesis.",
  "oauth.callback.missingCode":
    "El proveedor te devolvió sin terminar el inicio de sesión. Empiézalo de nuevo desde Omnesis.",
  "oauth.callback.flowNotFound":
    "Este inicio de sesión ha terminado o caducado. Empiézalo de nuevo desde Omnesis.",
  "oauth.callback.answeredOnCollector":
    "Este inicio de sesión se completa en el equipo que ejecuta el collector, no aquí.",
  "oauth.callback.alreadyUsed": "Este inicio de sesión ya se recibió.",
  "oauth.callback.success": "Omnesis está terminando el inicio de sesión.",
  "oauth.callback.deliveryFailed":
    "Omnesis no pudo pasar este inicio de sesión al ordenador que ejecuta la fuente. Inténtalo de nuevo desde Omnesis.",
  "oauth.consent.eyebrow": "Solicitud de acceso a Omnesis",
  "oauth.consent.title": "Autorizar a {clientName}",
  "oauth.consent.heading": "{clientName} quiere conectarse",
  "oauth.consent.intro":
    "{clientNameBold} es un nombre declarado por el cliente. Verifica los destinos de abajo antes de aprobar. Esta página temporal de autorización no está vinculada como dispositivo.",
  "oauth.consent.factResource": "Recurso MCP",
  "oauth.consent.factRedirects": "Redirige a",
  "oauth.consent.scanPrompt": "Escanea con Omnesis en iPhone o Android",
  "oauth.consent.qrAria": "Escanea para autorizar en la app móvil de Omnesis",
  "oauth.consent.qrFallback":
    "Abre Omnesis e introduce el código de autorización que aparece abajo.",
  "oauth.consent.qrUnavailable": "QR no disponible. Introduce el código.",
  "oauth.consent.codePrompt":
    "O abre un portal de Omnesis autenticado o la app móvil e introduce este código:",
  "oauth.consent.copyCodeAria": "Copiar código de autorización",
  "oauth.consent.stepsHint":
    "Omnesis te guiará en tres pasos: elegir qué puede hacer este cliente, elegir sus datos y privacidad, y revisar y permitir.",
  "oauth.consent.expiresStatus":
    "Esta solicitud caduca el {expiresAt}. Puedes aprobarla desde {link}.",
  "oauth.consent.connectLinkText": "Ajustes del portal → Acceso → Conectar un agente",
  "oauth.consent.state.approved.title": "Aprobada",
  "oauth.consent.state.approved.detail": "{clientName} puede terminar de conectarse.",
  "oauth.consent.state.denied.title": "Denegada",
  "oauth.consent.state.denied.detail": "No se compartió nada.",
  "oauth.consent.state.expired.title": "Caducada",
  "oauth.consent.state.expired.detail": "Esta solicitud de autorización ha caducado.",
  "oauth.consent.state.done.title": "Listo",
  "oauth.consent.state.done.detail": "Puedes cerrar esta página.",
  "oauth.consent.gone.title": "Solicitud de autorización no disponible",
  "oauth.consent.gone.heading": "Esta solicitud ya no está disponible",
  "oauth.consent.gone.p1":
    "Las solicitudes de autorización duran diez minutos y cada una se decide una sola vez. Esta ha caducado o ya se aprobó o denegó, así que el enlace y su código no volverán a funcionar.",
  "oauth.consent.gone.p2":
    "Para conectar este cliente, vuelve a iniciar la conexión desde el propio cliente (mostrará un código nuevo) y apruébala desde Omnesis en tu teléfono o desde {link}.",
  "oauth.consent.finished.title": "Conexión finalizada",
  "oauth.consent.finished.heading": "El cliente ya ha terminado de conectarse",
  "oauth.consent.finished.body": "Puedes cerrar esta ventana.",
  "startup.docTitle": "Iniciando · Omnesis",
  "startup.titleStarting": "Tu gateway se está iniciando",
  "startup.subtitleStarting": "Tu página se abrirá automáticamente cuando esté listo.",
  "startup.titleFailed": "Tu gateway no pudo iniciarse",
  "startup.subtitleFailed": "Consulta los registros del servicio del gateway para más detalles.",
  "startup.phaseFailed": "El inicio requiere atención",
  "startup.summaryFailed": "Esta página se reconectará si el gateway se reinicia.",
  "startup.titleStopping": "Tu gateway se está deteniendo",
  "startup.subtitleStopping": "Cerrando los servicios de forma segura.",
  "startup.phaseStopping": "Deteniendo servicios",
  "startup.summaryStopping": "Esperando a que vuelva el gateway.",
  "startup.phaseReady": "Listo",
  "startup.summaryReady": "Abriendo tu página…",
  "startup.cardAria": "Progreso de inicio del gateway",
  "startup.phaseInitial": "Progreso del inicio",
  "startup.stepsAria": "Pasos de inicio",
  "startup.summaryConnecting": "Conectando con tu gateway…",
  "startup.noscript":
    "Activa JavaScript para ver el progreso de inicio en directo y recarga para abrir tu página.",
  "startup.state.pending": "En espera",
  "startup.state.running": "En curso",
  "startup.state.succeeded": "Hecho",
  "startup.state.skipped": "No necesario",
  "startup.state.failed": "Falló",
  "startup.state.blocked": "Bloqueado",
  "startup.state.upNext": "Siguiente",
  "startup.elapsed": "{duration} transcurridos",
  "startup.stepsComplete": "{completed} de {total} pasos completados",
  "startup.stepsParallel": "Hay {count} pasos ejecutándose en paralelo.",
  "startup.migrationsCommitted": "{completed} de {total} migraciones confirmadas",
  "startup.applyingMigration": " · aplicando la migración {current}",
  "startup.reconnectingPhase": "Reconectando con tu gateway",
  "startup.reconnectingWithSnapshot":
    "Se muestra el último estado de inicio confirmado. Esperando una actualización…",
  "startup.reconnectingWithoutSnapshot":
    "Esperando el progreso de inicio del gateway. Esta página se reconectará automáticamente.",
  "push.deviceFallback": "Un dispositivo",
  "push.kind.ios": "Un dispositivo iOS",
  "push.kind.android": "Un dispositivo Android",
  "push.kind.collector": "Un collector",
  "push.kind.cli": "Un cliente de línea de comandos",
  "push.kind.portal": "Un navegador",
  "push.pairing.joinedTitle": "Nuevo dispositivo conectado",
  "push.pairing.joinedBody":
    "{device} se ha conectado a tu gateway. ¿No has sido tú? Toca para quitarlo.",
  "push.pairing.requestTitle": "¿Eres tú?",
  "push.pairing.requestBody": "{device} quiere conectarse a tu gateway. Toca para revisarlo.",
  "push.certIncident.title": "Se necesita una comprobación de seguridad",
  "push.certIncident.body":
    "Omnesis encontró un certificado de tu gateway que este no solicitó. Los dispositivos nuevos esperan ahora tu aprobación. En el gateway, ejecuta omnesis cloud status para ver los detalles.",
  "push.needsAuth.title": "Hay que volver a autenticarse",
  "push.needsAuth.body":
    "Inicia sesión de nuevo en {deviceName} para que {principal} siga sincronizando.",
  "push.sourcePerm.fallbackSource": "Fuente móvil",
  "push.sourcePerm.fallbackDevice": "el dispositivo afectado",
  "push.sourcePerm.fallbackLabel": "Acceso con permiso",
  "push.sourcePerm.fallbackImpact": "La recopilación de datos está degradada.",
  "push.sourcePerm.fallbackRemediation": "Abre Omnesis para reparar el acceso.",
  "push.sourcePerm.staleTitle": "Comprobación de fuente atrasada",
  "push.sourcePerm.staleBody":
    "No ha llegado ninguna comprobación reciente de permisos de {sourceName} desde ningún dispositivo que aporte datos. Abre Omnesis en {deviceName} u otro de esos dispositivos para verificar el acceso en segundo plano. Si un dispositivo ya no aporta a esta fuente, quítalo de Dispositivos vinculados.",
  "push.sourcePerm.title": "Un permiso de fuente requiere atención",
  "push.sourcePerm.body": "{sourceName} en {deviceName} — {label}: {impact} {remediation}",
  "push.sourceStopped.title": "Una fuente ha dejado de responder",
  "push.sourceStopped.body":
    "Omnesis no ha podido comprobar por completo {sources} en {deviceName} desde hace más tiempo de lo habitual. Pueden faltar datos recientes.",
  "push.sourceStopped.holdingBody":
    "Omnesis no ha podido comprobar por completo {sources} en {deviceName} desde hace más tiempo de lo habitual. A la espera: {watches}.",
  "push.quietDevice.title": "¿Sigues usando {deviceName}?",
  "push.quietDevice.body":
    "No ha enviado nada en dos semanas y Omnesis sigue esperándolo. Abre Omnesis en él para que se ponga al día o deja de esperarlo en Fuentes.",
  "push.quietDevice.holdingBody":
    "No ha enviado nada en dos semanas y Omnesis sigue esperándolo. A la espera: {watches}. Abre Omnesis en él para que se ponga al día o deja de esperarlo en Fuentes.",
  "push.privacy.title": "Se necesita una revisión de privacidad",
  "push.privacy.body": "Abre Omnesis para revisar una respuesta.",
  "push.tailscale.waitingTitle": "Dispositivo esperando para unirse",
  "push.tailscale.waitingWhere": " en {machine}",
  "push.tailscale.waitingBody":
    "{name}{where} quiere unirse mediante Tailscale. Toca para revisarlo.",
  "push.tailscale.joinedTitle": "Se ha unido un nuevo dispositivo",
  "push.tailscale.joinedBody":
    "{name} se unió a tu gateway mediante Tailscale. ¿No has sido tú? Quítalo en Dispositivos.",
};
