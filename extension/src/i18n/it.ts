// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ExtensionCatalog } from "./en.js";

export const it: ExtensionCatalog = {
  // Safari popup
  "safari.brandSub": "Acquisizione Safari",
  "safari.thisSite": "Questo sito",
  "safari.allSites": "Tutti i siti",
  "safari.pauseHour": "Metti in pausa per un'ora",
  "safari.pauseOpen": "Metti in pausa finché non riprendo",
  "safari.resume": "Riprendi acquisizione",
  "safari.checking": "Verifica…",
  "safari.unpairedHeadline": "Non ancora connesso",
  "safari.unpairedDetail":
    "Apri l'app Omnesis e abbinala al tuo gateway. Le pagine che leggi in Safari verranno salvate nel tuo indice.",
  "safari.queuedWaiting": {
    one: "{count} pagina in attesa di invio.",
    other: "{count} pagine in attesa di invio.",
  },
  "safari.lastSavedAt": "Ultima pagina salvata alle {time}.",
  "safari.waitingPolicyHeadline": "In attesa del gateway",
  "safari.waitingPolicyDetail":
    "Nulla viene acquisito finché {gatewayHost} non invia le impostazioni di acquisizione.",
  "safari.pausedHeadline": "Acquisizione in pausa",
  "safari.pausedUntil": "Riprende alle {time}.",
  "safari.pausedIndefinite": "In pausa finché non la riprendi.",
  "safari.refusedHeadline": "Apri l'app Omnesis",
  "safari.refusedDetail":
    "Il gateway ha rifiutato la connessione di Safari. Aprendo l'app si riconnette; le pagine già lette restano su questo dispositivo.",
  "safari.unreachableHeadline": "Impossibile raggiungere il gateway",
  "safari.unreachableDetail":
    "Le pagine restano su questo dispositivo e verranno inviate quando {gatewayHost} risponderà di nuovo.",
  "safari.siteExcludedHeadline": "Questo sito non viene acquisito",
  "safari.connectedTo": "Connesso a {gatewayHost}.",
  "safari.blockedHeadline": "Non ancora consentito su questo sito",
  "safari.blockedDetail":
    "Consenti Omnesis per questo sito nel menu pagina di Safari, poi ricarica la pagina. Finché non lo fai, nulla viene letto qui.",
  "safari.pageExcludedHeadline": "Questa pagina non viene acquisita",
  "safari.sensitiveFieldDetail":
    "Le pagine con campi password, codici o carte non vengono mai lette.",
  "safari.capturingHeadline": "Salvataggio delle pagine lette",
  "safari.includeSite": "Acquisisci di nuovo questo sito",
  "safari.excludeSite": "Non acquisire questo sito",
  "safari.appNoAnswer": "L'app Omnesis non ha risposto.",

  // Chrome shared / HTML
  "chrome.brandSub": "Acquisizione browser",
  "chrome.tellOmnesis": "Racconta a Omnesis",
  "chrome.tellOmnesisShortcutMissing":
    "Racconta a Omnesis · Assegna una scorciatoia in chrome://extensions/shortcuts",
  "chrome.tellOmnesisShortcut": "Racconta a Omnesis · {shortcut}",
  "chrome.yes": "Sì",
  "chrome.no": "No",
  "chrome.checking": "verifica…",
  "chrome.sourceFallback": "Sorgente",
  "chrome.pageFallback": "Pagina",
  "chrome.noteFallback": "Nota",
  "chrome.tryAgain": "Riprova",
  "chrome.workerUnavailable": "worker in background non disponibile",
  "chrome.workerShortUnavailable": "worker non disponibile",

  // Chrome badge & status presentation
  "chrome.badge.notPaired": "Omnesis — non abbinato",
  "chrome.badge.rejected":
    "Omnesis — pagine rifiutate dal gateway{reason}. Riabbina per risolvere.",
  "chrome.badge.badScope":
    "Omnesis — l'ambito di abbinamento è obsoleto o imprevisto; riabbina per usare solo write:web",
  "chrome.badge.missingHost":
    "Omnesis — manca l'accesso alle pagine HTTPS; apri le impostazioni di abbinamento per concederlo",
  "chrome.badge.handoffDelayed":
    "Omnesis — trasferimento dell'acquisizione in ritardo; nuovo tentativo finché la pagina resta aperta",
  "chrome.badge.serverPaused": "Omnesis — la raccolta da questo browser è in pausa in Omnesis",
  "chrome.badge.serverRemoved":
    "Omnesis — la sorgente Browser è stata rimossa in Omnesis; riabbina per riprendere",
  "chrome.badge.retry": "Omnesis — caricamento conservato per nuovo tentativo: {reason}",
  "chrome.badge.paused": "Omnesis — acquisizione in pausa",
  "chrome.badge.unreachable": "Omnesis — gateway non raggiungibile{queued}",
  "chrome.badge.unreachableQueued": "; {count} in coda",
  "chrome.badge.degraded": "Omnesis — verifica del gateway non conclusiva{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — in attesa delle impostazioni di acquisizione dal gateway; nulla viene acquisito",
  "chrome.badge.queueCorruption":
    "Omnesis — caricamenti danneggiati in sospeso scartati; le nuove acquisizioni continuano",
  "chrome.badge.queueOverflow":
    "Omnesis — raggiunto il limite locale di caricamento; i dati più vecchi in sospeso sono stati scartati",
  "chrome.badge.failure": "Omnesis — un caricamento è stato scartato: {reason}",
  "chrome.badge.queued": {
    one: "Omnesis — {count} caricamento in coda",
    other: "Omnesis — {count} caricamenti in coda",
  },
  "chrome.badge.ready": "Omnesis — pronto ad acquisire",

  "chrome.warn.gatewayVersion":
    "Questo gateway ({gatewayVersion}) è precedente ai requisiti di acquisizione di questa estensione ({floor}). Aggiorna il gateway.",
  "chrome.warn.rejected":
    "Le pagine vengono rifiutate dal gateway: {reason}. Riabbina questo browser per aggiornare il token.",
  "chrome.warn.missingWriteScope": "il token non ha l'ambito di scrittura richiesto",
  "chrome.warn.badScope":
    "L'abbinamento di questo browser ha un ambito obsoleto o imprevisto invece di solo write:web. Riabbina per risolvere.",
  "chrome.warn.missingHost":
    "Chrome non consente a Omnesis di osservare le pagine HTTPS. Apri le impostazioni di abbinamento e concedi l'accesso alle pagine HTTPS.",
  "chrome.warn.handoffDelayed":
    "Il trasferimento dell'acquisizione è in ritardo. Omnesis sta riprovando; tieni aperta la pagina.",
  "chrome.warn.serverPaused":
    "La raccolta da questo browser è in pausa in Omnesis. Riprendi lì la sorgente Browser per continuare.",
  "chrome.warn.serverRemoved":
    "Omnesis ha interrotto la raccolta da questo browser — la sorgente Browser è stata rimossa. Riabbina questo browser per riprendere.",
  "chrome.warn.retryDoc":
    "Caricamento pagina non riuscito: {reason}. Il caricamento è conservato e verrà ritentato automaticamente.",
  "chrome.warn.retryVisit":
    "Caricamento statistiche di visita non riuscito: {reason}. Il caricamento è conservato e verrà ritentato automaticamente.",
  "chrome.warn.unreachable":
    "Impossibile raggiungere il gateway in questo momento — le acquisizioni sono in coda e verranno sincronizzate al ritorno.",
  "chrome.warn.degraded":
    "Il gateway ha risposto, ma il controllo di integrità non è stato conclusivo{reason}. Omnesis ricontrollerà automaticamente.",
  "chrome.warn.waitingPolicy":
    "Le impostazioni di acquisizione non sono ancora state caricate dal gateway. Nulla viene acquisito finché non arrivano; Omnesis continua a provare.",
  "chrome.warn.queueCorruptionUnknown":
    "I caricamenti salvati in sospeso erano danneggiati e sono stati azzerati. Le nuove pagine continueranno a sincronizzarsi.",
  "chrome.warn.queueCorruptionCount": {
    one: "{count} caricamento danneggiato in sospeso è stato scartato. Le nuove pagine continueranno a sincronizzarsi.",
    other:
      "{count} caricamenti danneggiati in sospeso sono stati scartati. Le nuove pagine continueranno a sincronizzarsi.",
  },
  "chrome.warn.queueOverflow":
    "Raggiunto il limite locale di caricamento. Scartati {docs} e {visits}; le nuove acquisizioni continuano.",
  "chrome.warn.queueOverflowDocs": {
    one: "{count} caricamento pagina",
    other: "{count} caricamenti pagina",
  },
  "chrome.warn.queueOverflowVisits": {
    one: "{count} caricamento statistiche di visita",
    other: "{count} caricamenti statistiche di visita",
  },
  "chrome.warn.failureDoc": {
    one: "{count} caricamento pagina è stato scartato: {reason}.",
    other: "{count} caricamenti pagina sono stati scartati: {reason}.",
  },
  "chrome.warn.failureVisit": {
    one: "{count} caricamento statistiche di visita è stato scartato: {reason}.",
    other: "{count} caricamenti statistiche di visita sono stati scartati: {reason}.",
  },

  // Chrome current page
  "chrome.page.excl.excluded-domain": "Escluso — questo sito è nella tua lista",
  "chrome.page.excl.owned-domain": "Coperto da un'altra sorgente",
  "chrome.page.excl.built-in-domain": "Sito di posta, messaggistica o password",
  "chrome.page.excl.skipped-path": "Pagina di accesso, pagamento o credenziali",
  "chrome.page.excl.sensitive-field": "Campo password, codice o carta in questa pagina",
  "chrome.page.excl.gateway-host": "Questo è il tuo gateway Omnesis",
  "chrome.page.excl.removed-page": "Eliminata dal tuo indice",
  "chrome.page.excl.invalid-url": "Non idonea",
  "chrome.page.excl.paused": "Acquisizione in pausa",
  "chrome.page.excl.no-policy": "In attesa delle impostazioni di acquisizione",
  "chrome.page.excl.unpaired": "Non abbinato",
  "chrome.page.excl.fallback": "Esclusa dalle impostazioni di acquisizione",
  "chrome.page.accessMissing": "Accesso non concesso",
  "chrome.page.checkFailed": "Verifica non riuscita",
  "chrome.page.unavailable": "Non disponibile",
  "chrome.page.ineligible": "Non idonea",
  "chrome.page.watching": "Collegata (permanenza 5s)",
  "chrome.page.checking": "Verifica idoneità",
  "chrome.page.handoffDelayed": "Trasferimento in ritardo — nuovo tentativo",
  "chrome.page.notAttached": "Non osservata — ricarica la pagina",
  "chrome.page.notAttachedWarn":
    "Omnesis non sta osservando questa pagina già aperta. Ricarica la pagina per collegare l'acquisizione.",

  // Chrome popup
  "chrome.popup.connectIntro":
    "Salva le pagine che leggi nel tuo indice privato. Connettiti con un codice di abbinamento o con il tuo account Omnesis.",
  "chrome.popup.ackWarning": "Chiudi avviso perdite passate",
  "chrome.popup.connectBrowser": "Connetti browser",
  "chrome.popup.settings": "Impostazioni",
  "chrome.popup.reviewConnection": "Rivedi connessione",
  "chrome.popup.labelGateway": "Gateway",
  "chrome.popup.labelPending": "Caricamenti in sospeso",
  "chrome.popup.labelCurrentPage": "Pagina corrente",
  "chrome.popup.labelLastSync": "Ultima pagina sincronizzata",
  "chrome.popup.connectionDetails": "Dettagli connessione",
  "chrome.popup.labelChecked": "Gateway controllato",
  "chrome.popup.labelPaired": "Abbinato",
  "chrome.popup.labelScope": "Può indicizzare pagine",
  "chrome.popup.excludeHint":
    "I domini esclusi e le pause sono condivisi tra tutti i browser abbinati a questo gateway.",
  "chrome.popup.screenshotsLabel": "Salva uno screenshot di ogni pagina",
  "chrome.popup.screenshotsHint":
    "La parte visibile della pagina, condivisa tra tutti i browser abbinati. Gli screenshot non vengono oscurati come il testo; ciascuno viene eliminato con la sua pagina.",
  "chrome.popup.screenshotsNotAllowed":
    "Chrome non ha ancora consentito a questo browser di acquisire screenshot.",
  "chrome.popup.allowScreenshots": "Consenti screenshot",
  "chrome.popup.recentSummary": "Pagine sincronizzate di recente",
  "chrome.popup.justNow": "proprio ora",
  "chrome.popup.minutesAgo": "{count}m fa",
  "chrome.popup.hoursAgo": "{count}h fa",
  "chrome.popup.daysAgo": "{count}g fa",
  "chrome.popup.resumesInMin": "riprende tra {min}m",
  "chrome.popup.resumesInHr": "riprende tra {hr}h{minPart}",
  "chrome.popup.controlFailedWarn":
    "Il comando di acquisizione non ha raggiunto il worker dell'estensione. Ricarica l'estensione e riprova.",
  "chrome.popup.stateControlFailed": "Comando non riuscito",
  "chrome.popup.checkFailedWarn":
    "Il controllo in background dell'estensione non è riuscito. Ricarica questa estensione da chrome://extensions.",
  "chrome.popup.stateCheckFailed": "Verifica non riuscita",
  "chrome.popup.pausedAll": "Acquisizione in pausa in tutti i browser abbinati",
  "chrome.popup.pausedAllUntil": "Acquisizione in pausa in tutti i browser abbinati — {resumesIn}",
  "chrome.popup.resumeCapturing": "Riprendi acquisizione",
  "chrome.popup.pauseAllLabel": "Metti in pausa l'acquisizione in tutti i browser abbinati",
  "chrome.popup.pause1h": "1 ora",
  "chrome.popup.pause1d": "1 giorno",
  "chrome.popup.pauseIndef": "Finché non riprendo",
  "chrome.popup.stateNotCapturing": "Non in acquisizione",
  "chrome.popup.hostExcluded": "{host} è escluso.",
  "chrome.popup.excludeHost": "Escludi {host}",
  "chrome.popup.excludeFailed": "Impossibile escludere {host}: {error}",
  "chrome.popup.viaRelay": "tramite il relay Omnesis",
  "chrome.popup.stateUnpaired": "Non abbinato",
  "chrome.popup.statePaused": "In pausa",
  "chrome.popup.stateNotSyncing": "Non sincronizzato",
  "chrome.popup.stateSyncing": "Sincronizzazione",
  "chrome.popup.stateReady": "Pronto",

  // Chrome options
  "chrome.options.docTitle": "Omnesis — Impostazioni browser",
  "chrome.options.titlePaired": "Impostazioni browser",
  "chrome.options.titleSetup": "Configura acquisizione browser",
  "chrome.options.titleConnect": "Connetti a Omnesis",
  "chrome.options.descPaired":
    "Gestisci la connessione e le impostazioni di acquisizione di questo browser.",
  "chrome.options.descSetup":
    "Scegli un nome profilo e conferma cosa può acquisire questo browser.",
  "chrome.options.descConnect":
    "Crea un codice di abbinamento Estensione browser in Impostazioni → Dispositivi sul tuo gateway.",
  "chrome.options.tailscaleTitle": "Usi Tailscale?",
  "chrome.options.tailscaleP1":
    "Questo sembra un indirizzo Tailscale. Per un gateway privato, installa o apri Tailscale su questo computer e connettiti alla stessa rete Tailscale del tuo gateway. Poi riprova con lo stesso codice di abbinamento.",
  "chrome.options.tailscaleInstall": "Installa Tailscale",
  "chrome.options.tailscaleP2":
    "Se fallisce ancora, verifica che il gateway sia online e che Chrome si fidi del suo certificato HTTPS.",
  "chrome.options.connectedToPrefix": "Connesso a ",
  "chrome.options.captureOnly": "Solo acquisizione browser",
  "chrome.options.captureScopePrefix": "Ambito di acquisizione: ",
  "chrome.options.chromeNotWatching": "Chrome non consente a Omnesis di osservare le pagine HTTPS.",
  "chrome.options.grantHttps": "Concedi accesso alle pagine HTTPS",
  "chrome.options.unpair": "Disabbina",
  "chrome.options.connectManualAria": "Connetti con un codice di abbinamento",
  "chrome.options.wherePairingCode": "Dove ottenere un codice di abbinamento",
  "chrome.options.wherePairingCodePrefix": "Creane uno nel portale del gateway oppure esegui ",
  "chrome.options.gatewayUrlLabel": "URL del gateway",
  "chrome.options.gatewayUrlHint":
    "Usa un hostname HTTPS attendibile per il browser. Indirizzi IP e certificati non attendibili non sono supportati.",
  "chrome.options.pairingCodeLabel": "Codice di abbinamento",
  "chrome.options.pairingCodePlaceholder": "Codice a 10 caratteri",
  "chrome.options.continue": "Continua",
  "chrome.options.connectAccountAria": "Connetti con un account Omnesis",
  "chrome.options.haveAccount": "Hai un account Omnesis?",
  "chrome.options.accountHint": "Gli account sono solo su invito. Accedi con Google o una passkey.",
  "chrome.options.signIn": "Accedi a Omnesis",
  "chrome.options.chooseGateway": "Scegli il tuo gateway",
  "chrome.options.verifyDevicePrompt":
    "Apri Omnesis su un dispositivo che già usi e approva questo browser solo se il codice corrisponde:",
  "chrome.options.waitingApproval": "In attesa della tua approvazione…",
  "chrome.options.codesMatch": "I codici corrispondono — continua",
  "chrome.options.cancelSignIn": "Annulla accesso",
  "chrome.options.keepTabOpen": "Tieni aperta questa scheda finché la connessione non termina.",
  "chrome.options.profileNameTitle": "Nome di questo profilo Chrome",
  "chrome.options.profileLabelInput": "Nome profilo",
  "chrome.options.profilePlaceholder": "Chrome Lavoro",
  "chrome.options.profileHint":
    "Mostrato accanto alle pagine acquisite da questo profilo Chrome. Esempio: Chrome Lavoro, Chrome Personale.",
  "chrome.options.profileMissing":
    "Aggiungi un nome così Omnesis sa quale profilo Chrome ha acquisito ciascuna pagina.",
  "chrome.options.saveProfileName": "Salva nome profilo",
  "chrome.options.disclosureTitle": "Acquisizione browser",
  "chrome.options.disclosureP1":
    "Omnesis acquisisce il contenuto leggibile, l'URL e il titolo delle pagine HTTPS che leggi, insieme agli orari di visita, al tempo di permanenza attivo e al nome di questo profilo Chrome. Può includere pagine a cui hai effettuato l'accesso. Le acquisizioni vanno solo al gateway che scegli.",
  "chrome.options.disclosureP2":
    "Gli screenshot delle pagine sono disattivati se non li abiliti nelle Impostazioni. Quando sono attivi, salvano la parte visibile di ogni pagina acquisita senza oscuramento.",
  "chrome.options.disclosureP3Prefix":
    "Le finestre in incognito, le pagine di accesso e i siti esclusi non vengono mai acquisiti. Puoi mettere in pausa l'acquisizione, escludere siti o disabbinare in qualsiasi momento.",
  "chrome.options.privacyPolicy": "Informativa sulla privacy",
  "chrome.options.storageSummary": "Archiviazione e privacy",
  "chrome.options.storageBody":
    "L'acquisizione inizia dopo che una pagina resta attiva per almeno cinque secondi. Le acquisizioni attendono in una coda locale limitata per i nuovi tentativi. La credenziale del gateway, l'ID stabile del dispositivo browser, la coda e lo stato di consegna recente sono salvati localmente in questo profilo Chrome. Le impostazioni di acquisizione, inclusi gli screenshot delle pagine, sono salvate sul tuo gateway e condivise dai browser abbinati.",
  "chrome.options.captureConsent": "Ho capito e voglio avviare l'acquisizione browser.",
  "chrome.options.startCapturing": "Avvia acquisizione",
  "chrome.options.back": "Indietro",
  "chrome.options.unpairedAccessWarn":
    "L'accesso alle pagine di Chrome è ancora concesso, ma l'acquisizione è inattiva finché non è abbinato.",
  "chrome.options.removeHttpsAccess": "Rimuovi accesso alle pagine HTTPS",
  "chrome.options.excludedSitesTitle": "Siti esclusi",
  "chrome.options.excludedSitesDesc":
    "Questi siti non vengono mai acquisiti. I sottodomini sono inclusi e le esclusioni valgono per ogni browser connesso a questo gateway.",
  "chrome.options.addDomainLabel": "Aggiungi un dominio",
  "chrome.options.exclusionPurge": "Elimina anche le pagine già acquisite da questo dominio",
  "chrome.options.excludeDomainBtn": "Escludi dominio",
  "chrome.options.exclusionsEmpty": "Nessun dominio ancora escluso.",
  "chrome.options.exclusionsUnpaired":
    "Abbina questo browser per gestire le esclusioni condivise dai tuoi browser abbinati.",
  "chrome.options.exclusionsLoading":
    "Le impostazioni di acquisizione non sono ancora state caricate dal gateway.",
  "chrome.options.screenshotsTitle": "Screenshot delle pagine",
  "chrome.options.screenshotsDesc":
    "Quando è attivo, ogni browser abbinato al tuo gateway salva anche uno screenshot della parte visibile di ogni pagina che acquisisce e Omnesis lo mostra come anteprima della pagina. Gli screenshot non vengono oscurati come il testo acquisito: tutto ciò che appare sullo schermo è nell'immagine. Ogni screenshot viene eliminato con la sua pagina. Disattivo finché non lo attivi. Chrome consente a un'estensione di acquisire screenshot solo con accesso a tutti i siti, quindi l'attivazione chiede a Chrome quel permesso in questo browser; ogni altro browser abbinato lo chiede una volta, qui.",
  "chrome.options.allowScreenshotsBrowser": "Consenti screenshot in questo browser",
  "chrome.options.setupGateway": "Gateway: {url}",
  "chrome.options.accountConsentError":
    "Leggi l'informativa sull'acquisizione e conferma di voler avviare l'acquisizione browser.",
  "chrome.options.signInFailed": "Accesso non riuscito: {error}",
  "chrome.options.connectingGateway": "Connessione a {name}…",
  "chrome.options.approveBrowserInfo": "Approva questo browser su un dispositivo che già usi.",
  "chrome.options.approvedConfirmCode":
    "Approvato. Conferma che questo è il codice che hai confrontato sull'altro dispositivo.",
  "chrome.options.confirmCodesMatched":
    "Conferma che i codici corrispondono per completare la connessione.",
  "chrome.options.signInWindowInfo": "Accedi con Google o una passkey nella finestra di Omnesis.",
  "chrome.options.noGatewaysError":
    "Questo account non ha gateway. Connetti il tuo gateway a questo account Omnesis, poi riprova.",
  "chrome.options.gatewayOnline": "Online",
  "chrome.options.gatewayOffline": "Offline",
  "chrome.options.chooseGatewayInfo": "Scegli il gateway a cui connettere questo browser.",
  "chrome.options.chooseCaptureSettings":
    "Scegli le impostazioni di acquisizione per completare la connessione.",
  "chrome.options.couldNotContinue": "Impossibile continuare: {error}",
  "chrome.options.enterPairingCode": "Inserisci il codice di abbinamento dal tuo gateway.",
  "chrome.options.enterProfileName": "Inserisci il nome di questo profilo Chrome.",
  "chrome.options.profileNameTooLong": "Il nome del profilo Chrome è troppo lungo.",
  "chrome.options.startingCapture": "Avvio acquisizione browser…",
  "chrome.options.pairedGrantBelow": "{warning}. Concedi l'accesso alle pagine HTTPS qui sotto.",
  "chrome.options.pairedDone": "Abbinato. Puoi chiudere questa pagina.",
  "chrome.pairing.wrongKind":
    "Questo codice è per un altro tipo di dispositivo. In Omnesis apri Sorgenti, aggiungi Web Pages per ottenere un codice per questo browser, poi inserisci qui quel codice.",
  "chrome.options.couldNotStartCapture": "Impossibile avviare l'acquisizione: {error}",
  "chrome.options.setupCancelled":
    "Configurazione connessione annullata. Scegli di nuovo come connetterti.",
  "chrome.options.couldNotLoadConnection":
    "Impossibile caricare le impostazioni di connessione: {error}",
  "chrome.options.profileSaved": "Nome profilo Chrome salvato.",
  "chrome.options.couldNotSaveProfile": "Impossibile salvare il nome profilo: {error}",
  "chrome.options.unpairPermWarn":
    "Disabbinato, ma Chrome non è riuscito a rimuovere l'accesso alle pagine: {warning}. Rimuovilo nelle impostazioni di accesso ai siti dell'estensione.",
  "chrome.options.unpairedOk": "Disabbinato. L'estensione smetterà di inviare finché non riabbini.",
  "chrome.options.unpairFailed": "Disabbinamento non riuscito: {error}",
  "chrome.options.revokePermWarn":
    "Chrome non è riuscito a rimuovere l'accesso alle pagine: {warning}. Rimuovilo nelle impostazioni di accesso ai siti dell'estensione.",
  "chrome.options.httpsRemoved": "Accesso alle pagine HTTPS rimosso.",
  "chrome.options.couldNotRemoveAccess": "Impossibile rimuovere l'accesso alle pagine: {error}",
  "chrome.options.httpsGranted":
    "Accesso alle pagine HTTPS concesso. Ricarica le pagine già aperte per iniziare a osservarle.",
  "chrome.options.couldNotGrantAccess": "Impossibile concedere l'accesso alle pagine: {error}",
  "chrome.options.removeBtn": "Rimuovi",
  "chrome.options.couldNotUpdateExclusions": "Impossibile aggiornare le esclusioni: {error}",
  "chrome.options.domainNoLongerExcluded": "{domain} non è più escluso in nessun browser abbinato.",
  "chrome.options.invalidDomain": '"{value}" non è un dominio valido.',
  "chrome.options.domainExcludedPurged": {
    one: "{domain} è escluso in ogni browser abbinato; {count} pagina acquisita eliminata.",
    other: "{domain} è escluso in ogni browser abbinato; {count} pagine acquisite eliminate.",
  },
  "chrome.options.domainExcluded": "{domain} è escluso in ogni browser abbinato.",
  "chrome.options.signInCancelled":
    "Accesso annullato. Chiudi la finestra di accesso se è ancora aperta.",
  "chrome.options.couldNotLoadSettings":
    "Impossibile caricare le impostazioni dell'estensione: {error}. Ricarica l'estensione e questa pagina, poi riprova.",

  // Chrome options actions & screenshots
  "chrome.actions.couldNotSavePairing": "l'estensione non è riuscita a salvare l'abbinamento",
  "chrome.actions.couldNotSaveProfile": "l'estensione non è riuscita a salvare il nome profilo",
  "chrome.actions.couldNotActivateCapture":
    "l'estensione non è riuscita ad attivare l'acquisizione delle pagine",
  "chrome.screenshots.hintUnpaired":
    "Abbina questo browser per cambiare questa impostazione per i tuoi browser abbinati.",
  "chrome.screenshots.hintUnsupported":
    "Il tuo gateway richiede un aggiornamento prima di poter attivare gli screenshot delle pagine.",
  "chrome.screenshots.hintUnavailable":
    "Il tuo gateway non può salvare screenshot in questo momento, quindi non ne vengono acquisiti.",
  "chrome.screenshots.hintNeedPermission":
    "Gli screenshot sono attivi per i tuoi browser abbinati, ma Chrome non ha consentito a questo browser di acquisirli.",
  "chrome.screenshots.hintDefault":
    "Questa impostazione è condivisa da ogni browser abbinato a questo gateway. Chrome chiede a ciascun browser il permesso di acquisire screenshot.",
  "chrome.screenshots.allowOk": "Questo browser ora acquisisce gli screenshot delle pagine.",
  "chrome.screenshots.allowDenied": "Chrome non ha consentito gli screenshot in questo browser.",
  "chrome.screenshots.toggleDenied":
    "Chrome non ha consentito gli screenshot in questo browser, quindi non sono stati attivati.",
  "chrome.screenshots.couldNotChange": "Impossibile modificare gli screenshot: {error}",
  "chrome.screenshots.enabledOk":
    "Ogni browser abbinato ora salva uno screenshot di ogni pagina che acquisisce.",
  "chrome.screenshots.disabledOk":
    "I browser abbinati non salvano più gli screenshot delle pagine. Quelli già salvati restano con le rispettive pagine.",

  // Chrome notes & find HTML + panels
  "chrome.find.brandSub": "Indice personale",
  "chrome.find.inputAria": "Cerca in Omnesis",
  "chrome.find.inputPlaceholder": "Cosa stai cercando?",
  "chrome.find.searchAria": "Cerca",
  "chrome.find.agentSearchAria": "Cerca in modalità agente",
  "chrome.find.opening": "Apertura ricerca…",
  "chrome.find.openSettings": "Apri impostazioni",
  "chrome.find.agentAuto": "Modalità agente attivata automaticamente",
  "chrome.find.agentRequested": "Modalità agente attiva",
  "chrome.find.resultsAria": "Risultati di ricerca",
  "chrome.find.footerHint":
    "↑ ↓ per scegliere · Invio per aprire · Ctrl / ⌘ + Invio per una nuova copia.",
  "chrome.find.couldNotOpenResult": "Impossibile aprire questo risultato",
  "chrome.find.unavailableGateway": "La ricerca non è disponibile su questo gateway.",
  "chrome.find.unavailable":
    "La ricerca non è disponibile. Verifica la connessione al gateway e la modalità sperimentale.",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Ricerca in Omnesis…",
  "chrome.find.interrupted":
    "Ricerca interrotta. I risultati sono conservati; cerca di nuovo per continuare.",
  "chrome.find.emptyPrompt": "Trova qualcosa che ricordi.",
  "chrome.find.notSavedPressEnter":
    "Questa ricerca non è più salvata nel browser. Premi Invio per cercare di nuovo.",
  "chrome.find.pressEnter": "Premi Invio per cercare.",
  "chrome.find.noResults": "Nessun link del browser trovato. Prova una query diversa.",
  "chrome.find.resultsSummary": {
    one: "{count} risultato · ↑ ↓ per scegliere · Invio per aprire",
    other: "{count} risultati · ↑ ↓ per scegliere · Invio per aprire",
  },
  "chrome.find.openTabBadge": "Scheda aperta",
  "chrome.find.fromEvidence": "Da {titles}",
  "chrome.find.gatewayUnavailable": "Gateway non disponibile",
  "chrome.find.searchFailed": "Ricerca non riuscita",
  "chrome.find.searchFailedRetry": "Ricerca non riuscita. Riprova.",

  "chrome.notes.opening": "Apertura della nota…",
  "chrome.notes.newNoteBtn": "Nuova nota",
  "chrome.notes.editSavedLabel": "Modifica nota salvata",
  "chrome.notes.originalAttachedHint":
    "La pagina originale e il brano selezionato restano allegati.",
  "chrome.notes.saveChanges": "Salva modifiche",
  "chrome.notes.discardChanges": "Scarta modifiche",
  "chrome.notes.editsKeptHint":
    "Ctrl / ⌘ + Invio per salvare. Le modifiche sono conservate in questo browser.",
  "chrome.notes.selectedPassage": "Brano selezionato",
  "chrome.notes.yourNote": "La tua nota",
  "chrome.notes.notePlaceholder": "Cosa vorresti ricordare?",
  "chrome.notes.saveToOmnesis": "Salva in Omnesis",
  "chrome.notes.discardDraft": "Scarta bozza",
  "chrome.notes.draftsKeptHint":
    "Ctrl / ⌘ + Invio per salvare. Le bozze sono conservate in questo browser.",
  "chrome.notes.unsupported":
    "Racconta a Omnesis non è disponibile su questo gateway. La bozza è conservata.",
  "chrome.notes.disabled":
    "Racconta a Omnesis non è disponibile. Verifica la connessione al gateway e la modalità sperimentale. La bozza è conservata.",
  "chrome.notes.pendingSync": {
    one: "{count} nota in attesa di sincronizzazione. Conservata al sicuro in questo browser.",
    other: "{count} note in attesa di sincronizzazione. Conservate al sicuro in questo browser.",
  },
  "chrome.notes.saved": "Salvata in Omnesis.",
  "chrome.notes.writePrompt": "Scrivi una nota su questa pagina.",
  "chrome.notes.editUnsent": "Modifica nota non inviata: {title}",
  "chrome.notes.reopenFailed": "Impossibile riaprire la nota non inviata.",
  "chrome.notes.extensionUnavailable":
    "L'estensione non è disponibile. Riapri questo pannello per continuare.",
  "chrome.notes.charsOver": "{count} caratteri oltre il limite. Accorcia la nota o la citazione.",
  "chrome.notes.charsLeft": "{count} caratteri rimanenti, inclusi pagina e citazione",
  "chrome.notes.draftNotSaved":
    "Impossibile salvare la bozza. Tieni aperto questo pannello e riprova.",
  "chrome.notes.draftDiscarded":
    "Bozza scartata. Usa la scorciatoia, il menu della pagina o il popup per iniziare una nuova nota.",
  "chrome.notes.draftNotDiscarded": "La tua bozza non è stata scartata.",
  "chrome.notes.notSavedDraftKept": "La nota non è stata salvata. La bozza è conservata.",
  "chrome.notes.notSentDraftKept": "La nota non è stata inviata. La bozza è conservata.",
  "chrome.notes.savedOnPage": "Note salvate su questa pagina",
  "chrome.notes.editKeptRetry": "La modifica è conservata. Riprova.",
  "chrome.notes.savedUnavailable":
    "Le note salvate non sono disponibili. La modifica è conservata.",
  "chrome.notes.editBrowserSaveFailed":
    "Impossibile salvare la modifica in questo browser. Tieni aperto questo pannello e riprova.",
  "chrome.notes.changesSaved": "Modifiche salvate in Omnesis.",
  "chrome.notes.editNotSent": "La modifica non è stata inviata. Riprova.",
  "chrome.notes.newNoteConnectFailed":
    "Impossibile aprire una nuova nota. Verifica la connessione al gateway e riprova.",
  "chrome.notes.newNoteFailed": "Impossibile aprire una nuova nota. Riprova.",
  "chrome.notes.unpairCheckError":
    "Impossibile verificare le note non inviate. Riprova a disabbinare.",
  "chrome.notes.unpairConfirm":
    "Disabbinare elimina le bozze, le modifiche non salvate e le note non inviate di questo browser. Le note salvate restano in Omnesis. Disabbinare?",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "Accesso quasi completato…",
  "chrome.signIn.finishingDetail": "Omnesis sta collegando il tuo account.",
  "chrome.signIn.slow": "Torna a Omnesis",
  "chrome.signIn.slowDetail":
    "L’accesso è stato consegnato. La scheda di Omnesis mostra com’è andata.",
  "chrome.signIn.done": "Accesso effettuato",
  "chrome.signIn.closeTab": "Puoi chiudere questa scheda.",
  "chrome.signIn.refused": "Accesso rifiutato",
  "chrome.signIn.failed": "L’accesso non è stato completato",
  "chrome.signIn.retryDetail":
    "Torna alla scheda di Omnesis per riprovare. Puoi chiudere questa scheda.",
  "chrome.signIn.over": "Questo accesso è terminato",
};
