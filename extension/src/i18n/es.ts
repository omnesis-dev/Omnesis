// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ExtensionCatalog } from "./en.js";

export const es: ExtensionCatalog = {
  "safari.brandSub": "Captura de Safari",
  "safari.thisSite": "Este sitio",
  "safari.allSites": "Todos los sitios",
  "safari.pauseHour": "Pausar una hora",
  "safari.pauseOpen": "Pausar hasta reanudar",
  "safari.resume": "Reanudar captura",
  "safari.checking": "Comprobando…",
  "safari.unpairedHeadline": "Aún sin conexión",
  "safari.unpairedDetail":
    "Abre la app Omnesis y vincúlala con tu gateway. Las páginas que leas en Safari se guardarán en tu índice.",
  "safari.queuedWaiting": {
    one: "{count} página pendiente de envío.",
    other: "{count} páginas pendientes de envío.",
  },
  "safari.lastSavedAt": "Última página guardada a las {time}.",
  "safari.waitingPolicyHeadline": "Esperando a tu gateway",
  "safari.waitingPolicyDetail":
    "No se captura nada hasta que {gatewayHost} envíe sus ajustes de captura.",
  "safari.pausedHeadline": "La captura está en pausa",
  "safari.pausedUntil": "Se reanuda a las {time}.",
  "safari.pausedIndefinite": "En pausa hasta que la reanudes.",
  "safari.refusedHeadline": "Abre la app Omnesis",
  "safari.refusedDetail":
    "Tu gateway rechazó la conexión de Safari. Al abrir la app se vuelve a conectar; las páginas ya leídas se conservan en este dispositivo.",
  "safari.unreachableHeadline": "No se puede acceder a tu gateway",
  "safari.unreachableDetail":
    "Las páginas se conservan en este dispositivo y se envían cuando {gatewayHost} vuelva a responder.",
  "safari.siteExcludedHeadline": "Este sitio no se captura",
  "safari.connectedTo": "Conectado a {gatewayHost}.",
  "safari.blockedHeadline": "Aún sin permiso en este sitio",
  "safari.blockedDetail":
    "Permite Omnesis para este sitio web en el menú de página de Safari y recarga la página. Hasta entonces no se lee nada aquí.",
  "safari.pageExcludedHeadline": "Esta página no se captura",
  "safari.sensitiveFieldDetail":
    "Las páginas con un campo de contraseña, código o tarjeta nunca se leen.",
  "safari.capturingHeadline": "Guardando las páginas que lees",
  "safari.includeSite": "Volver a capturar este sitio",
  "safari.excludeSite": "No capturar este sitio",
  "safari.appNoAnswer": "La app Omnesis no respondió.",
  "chrome.brandSub": "Captura del navegador",
  "chrome.tellOmnesis": "Cuéntale a Omnesis",
  "chrome.tellOmnesisShortcutMissing":
    "Cuéntale a Omnesis · Asigna un atajo en chrome://extensions/shortcuts",
  "chrome.tellOmnesisShortcut": "Cuéntale a Omnesis · {shortcut}",
  "chrome.yes": "Sí",
  "chrome.no": "No",
  "chrome.checking": "comprobando…",
  "chrome.sourceFallback": "Fuente",
  "chrome.pageFallback": "Página",
  "chrome.noteFallback": "Nota",
  "chrome.tryAgain": "Reintentar",
  "chrome.workerUnavailable": "proceso en segundo plano no disponible",
  "chrome.workerShortUnavailable": "proceso no disponible",
  "chrome.badge.notPaired": "Omnesis — sin vincular",
  "chrome.badge.rejected":
    "Omnesis — el gateway rechazó páginas{reason}. Vuelve a vincular para solucionarlo.",
  "chrome.badge.badScope":
    "Omnesis — el permiso de vinculación está obsoleto o es inesperado; vuelve a vincular para usar solo write:web",
  "chrome.badge.missingHost":
    "Omnesis — falta el acceso a páginas HTTPS; abre los ajustes de vinculación para concederlo",
  "chrome.badge.handoffDelayed":
    "Omnesis — entrega de la captura retrasada; se reintenta mientras la página siga abierta",
  "chrome.badge.serverPaused":
    "Omnesis — la recopilación de este navegador está en pausa en Omnesis",
  "chrome.badge.serverRemoved":
    "Omnesis — la fuente del navegador se eliminó en Omnesis; vuelve a vincular para reanudar",
  "chrome.badge.retry": "Omnesis — envío retenido para reintentar: {reason}",
  "chrome.badge.paused": "Omnesis — captura en pausa",
  "chrome.badge.unreachable": "Omnesis — gateway inaccesible{queued}",
  "chrome.badge.unreachableQueued": "; {count} en cola",
  "chrome.badge.degraded": "Omnesis — la comprobación del gateway no fue concluyente{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — esperando los ajustes de captura del gateway; aún no se captura nada",
  "chrome.badge.queueCorruption":
    "Omnesis — se descartaron envíos pendientes dañados; las nuevas capturas continúan",
  "chrome.badge.queueOverflow":
    "Omnesis — se alcanzó el límite local de envíos; se descartaron datos pendientes antiguos",
  "chrome.badge.failure": "Omnesis — se descartó un envío: {reason}",
  "chrome.badge.queued": {
    one: "Omnesis — {count} envío en cola",
    other: "Omnesis — {count} envíos en cola",
  },
  "chrome.badge.ready": "Omnesis — listo para capturar",
  "chrome.warn.gatewayVersion":
    "Este gateway ({gatewayVersion}) no cumple los requisitos de captura de esta extensión ({floor}). Actualiza el gateway.",
  "chrome.warn.rejected":
    "El gateway está rechazando páginas: {reason}. Vuelve a vincular este navegador para renovar su token.",
  "chrome.warn.missingWriteScope": "al token le falta el permiso de escritura necesario",
  "chrome.warn.badScope":
    "La vinculación de este navegador tiene un permiso obsoleto o inesperado en lugar de solo write:web. Vuelve a vincularlo para solucionarlo.",
  "chrome.warn.missingHost":
    "Chrome no permite que Omnesis observe páginas HTTPS. Abre los ajustes de vinculación y concede acceso a páginas HTTPS.",
  "chrome.warn.handoffDelayed":
    "La entrega de la captura se ha retrasado. Omnesis lo está reintentando; mantén la página abierta.",
  "chrome.warn.serverPaused":
    "La recopilación de este navegador está en pausa en Omnesis. Reanuda allí la fuente del navegador para continuar.",
  "chrome.warn.serverRemoved":
    "Omnesis dejó de recopilar desde este navegador: se eliminó la fuente del navegador. Vuelve a vincularlo para reanudar.",
  "chrome.warn.retryDoc":
    "No se pudo enviar la página: {reason}. El envío se conserva y se reintentará automáticamente.",
  "chrome.warn.retryVisit":
    "No se pudieron enviar las estadísticas de visita: {reason}. El envío se conserva y se reintentará automáticamente.",
  "chrome.warn.unreachable":
    "No se puede acceder al gateway ahora; las capturas quedan en cola y se sincronizarán cuando vuelva.",
  "chrome.warn.degraded":
    "El gateway respondió, pero su comprobación de estado no fue concluyente{reason}. Omnesis volverá a comprobarlo automáticamente.",
  "chrome.warn.waitingPolicy":
    "Aún no se han cargado los ajustes de captura del gateway. No se captura nada hasta entonces; Omnesis sigue intentándolo.",
  "chrome.warn.queueCorruptionUnknown":
    "Los envíos pendientes almacenados estaban dañados y hubo que restablecerlos. Las páginas nuevas seguirán sincronizándose.",
  "chrome.warn.queueCorruptionCount": {
    one: "Se descartó {count} envío pendiente dañado. Las páginas nuevas seguirán sincronizándose.",
    other:
      "Se descartaron {count} envíos pendientes dañados. Las páginas nuevas seguirán sincronizándose.",
  },
  "chrome.warn.queueOverflow":
    "Se alcanzó el límite local de envíos. {docs} y {visits} descartados; las nuevas capturas continúan.",
  "chrome.warn.queueOverflowDocs": {
    one: "{count} envío de página",
    other: "{count} envíos de página",
  },
  "chrome.warn.queueOverflowVisits": {
    one: "{count} envío de estadísticas de visita",
    other: "{count} envíos de estadísticas de visita",
  },
  "chrome.warn.failureDoc": {
    one: "Se descartó {count} envío de página: {reason}.",
    other: "Se descartaron {count} envíos de página: {reason}.",
  },
  "chrome.warn.failureVisit": {
    one: "Se descartó {count} envío de estadísticas de visita: {reason}.",
    other: "Se descartaron {count} envíos de estadísticas de visita: {reason}.",
  },
  "chrome.page.excl.excluded-domain": "Excluida: este sitio está en tu lista",
  "chrome.page.excl.owned-domain": "Cubierta por otra fuente",
  "chrome.page.excl.built-in-domain": "Sitio de correo, mensajería o contraseñas",
  "chrome.page.excl.skipped-path": "Página de acceso, pago o credenciales",
  "chrome.page.excl.sensitive-field": "Campo de contraseña, código o tarjeta en esta página",
  "chrome.page.excl.gateway-host": "Este es tu gateway de Omnesis",
  "chrome.page.excl.removed-page": "Eliminada de tu índice",
  "chrome.page.excl.invalid-url": "No apta",
  "chrome.page.excl.paused": "Captura en pausa",
  "chrome.page.excl.no-policy": "Esperando ajustes de captura",
  "chrome.page.excl.unpaired": "Sin vincular",
  "chrome.page.excl.fallback": "Excluida por los ajustes de captura",
  "chrome.page.accessMissing": "Acceso no concedido",
  "chrome.page.checkFailed": "Falló la comprobación",
  "chrome.page.unavailable": "No disponible",
  "chrome.page.ineligible": "No apta",
  "chrome.page.watching": "Activada (5 s de permanencia)",
  "chrome.page.checking": "Comprobando si es apta",
  "chrome.page.handoffDelayed": "Entrega retrasada; reintentando",
  "chrome.page.notAttached": "No observada: recarga la página",
  "chrome.page.notAttachedWarn":
    "Omnesis no está observando esta página que ya estaba abierta. Recárgala para activar la captura.",
  "chrome.popup.connectIntro":
    "Guarda en tu índice privado las páginas que lees. Conéctate con un código de vinculación o tu cuenta de Omnesis.",
  "chrome.popup.ackWarning": "Descartar aviso de pérdida anterior",
  "chrome.popup.connectBrowser": "Conectar navegador",
  "chrome.popup.settings": "Ajustes",
  "chrome.popup.reviewConnection": "Revisar conexión",
  "chrome.popup.labelGateway": "Gateway",
  "chrome.popup.labelPending": "Envíos pendientes",
  "chrome.popup.labelCurrentPage": "Página actual",
  "chrome.popup.labelLastSync": "Última página sincronizada",
  "chrome.popup.connectionDetails": "Detalles de la conexión",
  "chrome.popup.labelChecked": "Gateway comprobado",
  "chrome.popup.labelPaired": "Vinculado",
  "chrome.popup.labelScope": "Puede indexar páginas",
  "chrome.popup.excludeHint":
    "Todos los navegadores vinculados a este gateway comparten los dominios excluidos y las pausas.",
  "chrome.popup.screenshotsLabel": "Guardar captura de pantalla de cada página",
  "chrome.popup.screenshotsHint":
    "La parte visible de la página; lo comparten todos los navegadores vinculados. Las capturas de pantalla no se censuran como el texto; cada una se elimina con su página.",
  "chrome.popup.screenshotsNotAllowed":
    "Chrome aún no ha permitido que este navegador haga capturas de pantalla.",
  "chrome.popup.allowScreenshots": "Permitir capturas de pantalla",
  "chrome.popup.recentSummary": "Páginas sincronizadas recientemente",
  "chrome.popup.justNow": "ahora mismo",
  "chrome.popup.minutesAgo": "hace {count} min",
  "chrome.popup.hoursAgo": "hace {count} h",
  "chrome.popup.daysAgo": "hace {count} d",
  "chrome.popup.resumesInMin": "se reanuda en {min} min",
  "chrome.popup.resumesInHr": "se reanuda en {hr} h{minPart}",
  "chrome.popup.controlFailedWarn":
    "La orden de captura no llegó al proceso en segundo plano de la extensión. Recarga la extensión e inténtalo de nuevo.",
  "chrome.popup.stateControlFailed": "Falló la orden",
  "chrome.popup.checkFailedWarn":
    "Falló la comprobación en segundo plano de la extensión. Recarga esta extensión desde chrome://extensions.",
  "chrome.popup.stateCheckFailed": "Falló la comprobación",
  "chrome.popup.pausedAll": "Captura en pausa en todos los navegadores vinculados",
  "chrome.popup.pausedAllUntil":
    "Captura en pausa en todos los navegadores vinculados: {resumesIn}",
  "chrome.popup.resumeCapturing": "Reanudar captura",
  "chrome.popup.pauseAllLabel": "Pausar captura en todos los navegadores vinculados",
  "chrome.popup.pause1h": "1 hora",
  "chrome.popup.pause1d": "1 día",
  "chrome.popup.pauseIndef": "Hasta reanudar",
  "chrome.popup.stateNotCapturing": "Sin capturar",
  "chrome.popup.hostExcluded": "{host} está excluido.",
  "chrome.popup.excludeHost": "Excluir {host}",
  "chrome.popup.excludeFailed": "No se pudo excluir {host}: {error}",
  "chrome.popup.viaRelay": "a través del relé de Omnesis",
  "chrome.popup.stateUnpaired": "Sin vincular",
  "chrome.popup.statePaused": "En pausa",
  "chrome.popup.stateNotSyncing": "Sin sincronizar",
  "chrome.popup.stateSyncing": "Sincronizando",
  "chrome.popup.stateReady": "Listo",
  "chrome.options.docTitle": "Omnesis — Ajustes del navegador",
  "chrome.options.titlePaired": "Ajustes del navegador",
  "chrome.options.titleSetup": "Configurar la captura del navegador",
  "chrome.options.titleConnect": "Conectar a Omnesis",
  "chrome.options.descPaired": "Gestiona la conexión y los ajustes de captura de este navegador.",
  "chrome.options.descSetup":
    "Elige un nombre de perfil y confirma qué puede capturar este navegador.",
  "chrome.options.descConnect":
    "Crea un código de vinculación de extensión de navegador en Ajustes → Dispositivos de tu gateway.",
  "chrome.options.tailscaleTitle": "¿Usas Tailscale?",
  "chrome.options.tailscaleP1":
    "Parece una dirección de Tailscale. Para un gateway privado, instala o abre Tailscale en este equipo y conéctate a la misma red Tailscale que tu gateway. Después, inténtalo de nuevo con el mismo código de vinculación.",
  "chrome.options.tailscaleInstall": "Instalar Tailscale",
  "chrome.options.tailscaleP2":
    "Si sigue fallando, comprueba que el gateway esté en línea y que Chrome confíe en su certificado HTTPS.",
  "chrome.options.connectedToPrefix": "Conectado a ",
  "chrome.options.captureOnly": "Solo captura del navegador",
  "chrome.options.captureScopePrefix": "Alcance de captura: ",
  "chrome.options.chromeNotWatching": "Chrome no permite que Omnesis observe páginas HTTPS.",
  "chrome.options.grantHttps": "Conceder acceso a páginas HTTPS",
  "chrome.options.unpair": "Desvincular",
  "chrome.options.connectManualAria": "Conectar con un código de vinculación",
  "chrome.options.wherePairingCode": "Dónde obtener un código de vinculación",
  "chrome.options.wherePairingCodePrefix": "Crea uno en el portal de tu gateway o ejecuta ",
  "chrome.options.gatewayUrlLabel": "URL del gateway",
  "chrome.options.gatewayUrlHint":
    "Usa un nombre de host HTTPS en el que confíe el navegador. No se admiten direcciones IP ni certificados no fiables.",
  "chrome.options.pairingCodeLabel": "Código de vinculación",
  "chrome.options.pairingCodePlaceholder": "Código de 10 caracteres",
  "chrome.options.continue": "Continuar",
  "chrome.options.connectAccountAria": "Conectar con una cuenta de Omnesis",
  "chrome.options.haveAccount": "¿Tienes una cuenta de Omnesis?",
  "chrome.options.accountHint":
    "Las cuentas son solo por invitación. Inicia sesión con Google o una passkey.",
  "chrome.options.signIn": "Iniciar sesión en Omnesis",
  "chrome.options.chooseGateway": "Elige tu gateway",
  "chrome.options.verifyDevicePrompt":
    "Abre Omnesis en un dispositivo que ya uses y aprueba este navegador solo si su código coincide:",
  "chrome.options.waitingApproval": "Esperando tu aprobación…",
  "chrome.options.codesMatch": "Los códigos coinciden: continuar",
  "chrome.options.cancelSignIn": "Cancelar inicio de sesión",
  "chrome.options.keepTabOpen": "Mantén esta pestaña abierta hasta completar la configuración.",
  "chrome.options.profileNameTitle": "Nombre de este perfil de Chrome",
  "chrome.options.profileLabelInput": "Nombre del perfil",
  "chrome.options.profilePlaceholder": "Chrome del trabajo",
  "chrome.options.profileHint":
    "Se muestra junto a las páginas capturadas desde este perfil de Chrome. Ejemplo: Chrome del trabajo, Chrome personal.",
  "chrome.options.profileMissing":
    "Añade un nombre para que Omnesis sepa qué perfil de Chrome capturó cada página.",
  "chrome.options.saveProfileName": "Guardar nombre del perfil",
  "chrome.options.disclosureTitle": "Captura del navegador",
  "chrome.options.disclosureP1":
    "Omnesis captura el contenido legible, la URL y el título de las páginas HTTPS que lees, junto con las horas de visita, el tiempo de atención y el nombre de este perfil de Chrome. Esto puede incluir páginas en las que has iniciado sesión. Las capturas solo van al gateway que elijas.",
  "chrome.options.disclosureP2":
    "Las capturas de pantalla de páginas están desactivadas salvo que las actives en Ajustes. Si las activas, guardan sin censurar la parte visible de cada página capturada.",
  "chrome.options.disclosureP3Prefix":
    "Nunca se capturan las ventanas de incógnito, las páginas de inicio de sesión ni los sitios excluidos. Puedes pausar la captura, excluir sitios o desvincular en cualquier momento.",
  "chrome.options.privacyPolicy": "Política de privacidad",
  "chrome.options.storageSummary": "Almacenamiento y privacidad",
  "chrome.options.storageBody":
    "La captura empieza cuando una página permanece activa al menos cinco segundos. Las capturas esperan en una cola local de reintentos con límite. La credencial del gateway, el ID estable del navegador, la cola y el estado de los envíos recientes se guardan localmente en este perfil de Chrome. Los ajustes de captura, incluidas las capturas de pantalla, se guardan en tu gateway y los comparten sus navegadores vinculados.",
  "chrome.options.captureConsent": "Lo entiendo y quiero iniciar la captura del navegador.",
  "chrome.options.startCapturing": "Empezar a capturar",
  "chrome.options.back": "Atrás",
  "chrome.options.unpairedAccessWarn":
    "Chrome sigue teniendo acceso a las páginas, pero la captura está inactiva mientras no haya vinculación.",
  "chrome.options.removeHttpsAccess": "Quitar acceso a páginas HTTPS",
  "chrome.options.excludedSitesTitle": "Sitios excluidos",
  "chrome.options.excludedSitesDesc":
    "Estos sitios nunca se capturan. Se incluyen los subdominios, y las exclusiones se aplican a todos los navegadores conectados a este gateway.",
  "chrome.options.addDomainLabel": "Añadir un dominio",
  "chrome.options.exclusionPurge": "Eliminar también las páginas ya capturadas de este dominio",
  "chrome.options.excludeDomainBtn": "Excluir dominio",
  "chrome.options.exclusionsEmpty": "Aún no hay dominios excluidos.",
  "chrome.options.exclusionsUnpaired":
    "Vincula este navegador para gestionar las exclusiones compartidas entre tus navegadores vinculados.",
  "chrome.options.exclusionsLoading": "Aún no se han cargado los ajustes de captura del gateway.",
  "chrome.options.screenshotsTitle": "Capturas de pantalla de páginas",
  "chrome.options.screenshotsDesc":
    "Con esta opción activada, cada navegador vinculado a tu gateway guarda además una captura de pantalla de la parte visible de cada página que captura, y Omnesis la muestra como vista previa de la página. Las capturas de pantalla no se censuran como el texto capturado: todo lo que la página muestre aparece en la imagen. Cada captura se elimina con su página. Desactivada salvo que la actives. Chrome solo permite que una extensión haga capturas con acceso a todos los sitios, así que al activarla Chrome te pedirá ese permiso en este navegador; los demás navegadores vinculados lo piden una vez, aquí.",
  "chrome.options.allowScreenshotsBrowser": "Permitir capturas en este navegador",
  "chrome.options.setupGateway": "Gateway: {url}",
  "chrome.options.accountConsentError":
    "Lee la información sobre la captura y confirma que quieres iniciar la captura del navegador.",
  "chrome.options.signInFailed": "Falló el inicio de sesión: {error}",
  "chrome.options.connectingGateway": "Conectando a {name}…",
  "chrome.options.approveBrowserInfo": "Aprueba este navegador en un dispositivo que ya uses.",
  "chrome.options.approvedConfirmCode":
    "Aprobado. Confirma que este es el código que comparaste en tu otro dispositivo.",
  "chrome.options.confirmCodesMatched":
    "Confirma que los códigos coincidían para terminar de conectar.",
  "chrome.options.signInWindowInfo":
    "Inicia sesión con Google o una passkey en la ventana de Omnesis.",
  "chrome.options.noGatewaysError":
    "Esta cuenta no tiene gateways. Conecta tu gateway a esta cuenta de Omnesis e inténtalo de nuevo.",
  "chrome.options.gatewayOnline": "En línea",
  "chrome.options.gatewayOffline": "Sin conexión",
  "chrome.options.chooseGatewayInfo": "Elige el gateway al que conectar este navegador.",
  "chrome.options.chooseCaptureSettings": "Elige tus ajustes de captura para terminar de conectar.",
  "chrome.options.couldNotContinue": "No se pudo continuar: {error}",
  "chrome.options.enterPairingCode": "Introduce el código de vinculación de tu gateway.",
  "chrome.options.enterProfileName": "Introduce el nombre de este perfil de Chrome.",
  "chrome.options.profileNameTooLong": "El nombre del perfil de Chrome es demasiado largo.",
  "chrome.options.startingCapture": "Iniciando la captura del navegador…",
  "chrome.options.pairedGrantBelow": "{warning}. Concede abajo el acceso a páginas HTTPS.",
  "chrome.options.pairedDone": "Vinculado. Puedes cerrar esta página.",
  "chrome.pairing.wrongKind":
    "Este código es para otro tipo de dispositivo. En Omnesis, abre Fuentes, añade Web Pages para obtener un código para este navegador e introdúcelo aquí.",
  "chrome.options.couldNotStartCapture": "No se pudo iniciar la captura: {error}",
  "chrome.options.setupCancelled":
    "Configuración de la conexión cancelada. Elige de nuevo cómo conectarte.",
  "chrome.options.couldNotLoadConnection": "No se pudieron cargar los ajustes de conexión: {error}",
  "chrome.options.profileSaved": "Nombre del perfil de Chrome guardado.",
  "chrome.options.couldNotSaveProfile": "No se pudo guardar el nombre del perfil: {error}",
  "chrome.options.unpairPermWarn":
    "Desvinculado, pero Chrome no pudo quitar el acceso a las páginas: {warning}. Quítalo en los ajustes de acceso a sitios de la extensión.",
  "chrome.options.unpairedOk":
    "Desvinculado. La extensión dejará de enviar hasta que vuelvas a vincularla.",
  "chrome.options.unpairFailed": "No se pudo desvincular: {error}",
  "chrome.options.revokePermWarn":
    "Chrome no pudo quitar el acceso a las páginas: {warning}. Quítalo en los ajustes de acceso a sitios de la extensión.",
  "chrome.options.httpsRemoved": "Acceso a páginas HTTPS eliminado.",
  "chrome.options.couldNotRemoveAccess": "No se pudo quitar el acceso a las páginas: {error}",
  "chrome.options.httpsGranted":
    "Acceso a páginas HTTPS concedido. Recarga las páginas ya abiertas para empezar a observarlas.",
  "chrome.options.couldNotGrantAccess": "No se pudo conceder el acceso a las páginas: {error}",
  "chrome.options.removeBtn": "Quitar",
  "chrome.options.couldNotUpdateExclusions": "No se pudieron actualizar las exclusiones: {error}",
  "chrome.options.domainNoLongerExcluded":
    "{domain} ya no está excluido en ningún navegador vinculado.",
  "chrome.options.invalidDomain": '"{value}" no es un dominio válido.',
  "chrome.options.domainExcludedPurged": {
    one: "{domain} está excluido en todos los navegadores vinculados; se eliminó {count} página capturada.",
    other:
      "{domain} está excluido en todos los navegadores vinculados; se eliminaron {count} páginas capturadas.",
  },
  "chrome.options.domainExcluded": "{domain} está excluido en todos los navegadores vinculados.",
  "chrome.options.signInCancelled":
    "Inicio de sesión cancelado. Cierra la ventana de inicio de sesión si sigue abierta.",
  "chrome.options.couldNotLoadSettings":
    "No se pudieron cargar los ajustes de la extensión: {error}. Recarga la extensión y esta página e inténtalo de nuevo.",
  "chrome.actions.couldNotSavePairing": "la extensión no pudo guardar la vinculación",
  "chrome.actions.couldNotSaveProfile": "la extensión no pudo guardar el nombre del perfil",
  "chrome.actions.couldNotActivateCapture": "la extensión no pudo activar la captura de páginas",
  "chrome.screenshots.hintUnpaired":
    "Vincula este navegador para cambiar este ajuste en tus navegadores vinculados.",
  "chrome.screenshots.hintUnsupported":
    "Hay que actualizar tu gateway para activar las capturas de pantalla.",
  "chrome.screenshots.hintUnavailable":
    "Tu gateway no puede guardar capturas de pantalla ahora, así que no se hace ninguna.",
  "chrome.screenshots.hintNeedPermission":
    "Las capturas están activadas para tus navegadores vinculados, pero Chrome no ha permitido que este navegador las haga.",
  "chrome.screenshots.hintDefault":
    "Este ajuste lo comparten todos los navegadores vinculados a este gateway. Chrome pide permiso para hacer capturas en cada navegador.",
  "chrome.screenshots.allowOk": "Este navegador ya hace capturas de pantalla de las páginas.",
  "chrome.screenshots.allowDenied":
    "Chrome no permitió las capturas de pantalla en este navegador.",
  "chrome.screenshots.toggleDenied":
    "Chrome no permitió las capturas en este navegador, así que no se activaron.",
  "chrome.screenshots.couldNotChange": "No se pudieron cambiar las capturas de pantalla: {error}",
  "chrome.screenshots.enabledOk":
    "Ahora cada navegador vinculado guarda una captura de pantalla de cada página que captura.",
  "chrome.screenshots.disabledOk":
    "Los navegadores vinculados ya no guardan capturas de pantalla. Las guardadas siguen con sus páginas.",
  "chrome.find.brandSub": "Índice personal",
  "chrome.find.inputAria": "Buscar en Omnesis",
  "chrome.find.inputPlaceholder": "¿Qué estás buscando?",
  "chrome.find.searchAria": "Buscar",
  "chrome.find.agentSearchAria": "Buscar con modo agente",
  "chrome.find.opening": "Abriendo búsqueda…",
  "chrome.find.openSettings": "Abrir ajustes",
  "chrome.find.agentAuto": "Modo agente activado automáticamente",
  "chrome.find.agentRequested": "Modo agente activado",
  "chrome.find.resultsAria": "Resultados de búsqueda",
  "chrome.find.footerHint":
    "↑ ↓ para elegir · Enter para abrir · Ctrl / ⌘ + Enter para una copia nueva.",
  "chrome.find.couldNotOpenResult": "No se pudo abrir este resultado",
  "chrome.find.unavailableGateway": "La búsqueda no está disponible en este gateway.",
  "chrome.find.unavailable":
    "La búsqueda no está disponible. Comprueba la conexión con el gateway y el modo experimental.",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Buscando en tu Omnesis…",
  "chrome.find.interrupted":
    "La búsqueda se interrumpió. Se conservan los resultados; busca de nuevo para continuar.",
  "chrome.find.emptyPrompt": "Encuentra algo que recuerdes.",
  "chrome.find.notSavedPressEnter":
    "Esta búsqueda ya no está guardada en el navegador. Pulsa Enter para buscar de nuevo.",
  "chrome.find.pressEnter": "Pulsa Enter para buscar.",
  "chrome.find.noResults": "No se encontraron enlaces del navegador. Prueba otra consulta.",
  "chrome.find.resultsSummary": {
    one: "{count} resultado · ↑ ↓ para elegir · Enter para abrir",
    other: "{count} resultados · ↑ ↓ para elegir · Enter para abrir",
  },
  "chrome.find.openTabBadge": "Pestaña abierta",
  "chrome.find.fromEvidence": "De {titles}",
  "chrome.find.gatewayUnavailable": "Gateway no disponible",
  "chrome.find.searchFailed": "Falló la búsqueda",
  "chrome.find.searchFailedRetry": "Falló la búsqueda. Inténtalo de nuevo.",
  "chrome.notes.opening": "Abriendo tu nota…",
  "chrome.notes.newNoteBtn": "Nueva nota",
  "chrome.notes.editSavedLabel": "Editar nota guardada",
  "chrome.notes.originalAttachedHint":
    "La página original y el fragmento seleccionado siguen adjuntos.",
  "chrome.notes.saveChanges": "Guardar cambios",
  "chrome.notes.discardChanges": "Descartar cambios",
  "chrome.notes.editsKeptHint":
    "Ctrl / ⌘ + Enter para guardar. Los cambios se conservan en este navegador.",
  "chrome.notes.selectedPassage": "Fragmento seleccionado",
  "chrome.notes.yourNote": "Tu nota",
  "chrome.notes.notePlaceholder": "¿Qué quieres recordar?",
  "chrome.notes.saveToOmnesis": "Guardar en Omnesis",
  "chrome.notes.discardDraft": "Descartar borrador",
  "chrome.notes.draftsKeptHint":
    "Ctrl / ⌘ + Enter para guardar. Los borradores se conservan en este navegador.",
  "chrome.notes.unsupported":
    "Cuéntale a Omnesis no está disponible en este gateway. Tu borrador se conserva.",
  "chrome.notes.disabled":
    "Cuéntale a Omnesis no está disponible. Comprueba la conexión con el gateway y el modo experimental. Tu borrador se conserva.",
  "chrome.notes.pendingSync": {
    one: "{count} nota pendiente de sincronizar. Está a salvo en este navegador.",
    other: "{count} notas pendientes de sincronizar. Están a salvo en este navegador.",
  },
  "chrome.notes.saved": "Guardado en Omnesis.",
  "chrome.notes.writePrompt": "Escribe una nota sobre esta página.",
  "chrome.notes.editUnsent": "Editar nota sin enviar: {title}",
  "chrome.notes.reopenFailed": "No se pudo reabrir tu nota sin enviar.",
  "chrome.notes.extensionUnavailable":
    "La extensión no está disponible. Vuelve a abrir este panel para continuar.",
  "chrome.notes.charsOver": "{count} caracteres de más. Acorta tu nota o la cita.",
  "chrome.notes.charsLeft": "Quedan {count} caracteres, incluidas la página y la cita",
  "chrome.notes.draftNotSaved":
    "No se pudo guardar el borrador. Mantén este panel abierto e inténtalo de nuevo.",
  "chrome.notes.draftDiscarded":
    "Borrador descartado. Usa el atajo, el menú de la página o la ventana emergente para empezar una nota nueva.",
  "chrome.notes.draftNotDiscarded": "Tu borrador no se ha descartado.",
  "chrome.notes.notSavedDraftKept": "Tu nota no se guardó. El borrador se conserva.",
  "chrome.notes.notSentDraftKept": "Tu nota no se envió. El borrador se conserva.",
  "chrome.notes.savedOnPage": "Notas guardadas en esta página",
  "chrome.notes.editKeptRetry": "Tu cambio se conserva. Inténtalo de nuevo.",
  "chrome.notes.savedUnavailable":
    "Las notas guardadas no están disponibles. Tu cambio se conserva.",
  "chrome.notes.editBrowserSaveFailed":
    "No se pudo guardar tu cambio en este navegador. Mantén este panel abierto e inténtalo de nuevo.",
  "chrome.notes.changesSaved": "Cambios guardados en Omnesis.",
  "chrome.notes.editNotSent": "Tu cambio no se envió. Inténtalo de nuevo.",
  "chrome.notes.newNoteConnectFailed":
    "No se pudo abrir una nota nueva. Comprueba la conexión con el gateway e inténtalo de nuevo.",
  "chrome.notes.newNoteFailed": "No se pudo abrir una nota nueva. Inténtalo de nuevo.",
  "chrome.notes.unpairCheckError":
    "No se pudieron comprobar las notas sin enviar. Intenta desvincular de nuevo.",
  "chrome.notes.unpairConfirm":
    "Al desvincular se eliminan los borradores, los cambios sin guardar y las notas sin enviar de este navegador. Las notas guardadas permanecen en Omnesis. ¿Desvincular?",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "Terminando el inicio de sesión…",
  "chrome.signIn.finishingDetail": "Omnesis está conectando tu cuenta.",
  "chrome.signIn.slow": "Vuelve a Omnesis",
  "chrome.signIn.slowDetail":
    "El inicio de sesión se ha entregado. La pestaña de Omnesis muestra el resultado.",
  "chrome.signIn.done": "Sesión iniciada",
  "chrome.signIn.closeTab": "Puedes cerrar esta pestaña.",
  "chrome.signIn.refused": "Inicio de sesión rechazado",
  "chrome.signIn.failed": "El inicio de sesión no terminó",
  "chrome.signIn.retryDetail":
    "Vuelve a la pestaña de Omnesis para intentarlo de nuevo. Puedes cerrar esta pestaña.",
  "chrome.signIn.over": "Este inicio de sesión ha terminado",
};
