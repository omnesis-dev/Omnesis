// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GatewayI18nKey } from "./en.js";

export const it: Record<GatewayI18nKey, string> = {
  // OAuth callback
  "oauth.callback.headingSuccess": "Accesso ricevuto",
  "oauth.callback.headingCancelled": "Accesso annullato",
  "oauth.callback.headingError": "L’accesso non è stato completato",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "Puoi chiudere questa pagina e tornare su Omnesis.",
  "oauth.callback.error.access_denied": "Non è stato collegato nulla.",
  "oauth.callback.error.invalid_request":
    "Il provider OAuth ha rifiutato la richiesta perché non valida.",
  "oauth.callback.error.invalid_client":
    "Le credenziali del client OAuth non sono configurate correttamente.",
  "oauth.callback.error.invalid_grant": "La concessione di autorizzazione è stata rifiutata.",
  "oauth.callback.error.unauthorized_client":
    "Il client OAuth non è autorizzato per questo tipo di concessione.",
  "oauth.callback.error.unsupported_response_type":
    "Il provider OAuth non supporta il tipo di risposta richiesto.",
  "oauth.callback.error.invalid_scope":
    "Gli ambiti richiesti sono stati rifiutati dal provider OAuth.",
  "oauth.callback.error.server_error": "Il provider OAuth ha restituito un errore interno.",
  "oauth.callback.error.temporarily_unavailable":
    "Il provider OAuth è temporaneamente non disponibile.",
  "oauth.callback.error.generic":
    "Il provider OAuth ha restituito un errore. Riprova dall'app Omnesis.",
  "oauth.callback.missingState":
    "Questa pagina è stata aperta senza un accesso in corso. Avvia l’accesso da Omnesis.",
  "oauth.callback.missingCode":
    "Il fornitore ti ha rimandato indietro senza completare l’accesso. Ricomincia da Omnesis.",
  "oauth.callback.flowNotFound": "Questo accesso è terminato o scaduto. Ricomincia da Omnesis.",
  "oauth.callback.answeredOnCollector":
    "Questo accesso va completato sulla macchina su cui gira il collector, non qui.",
  "oauth.callback.alreadyUsed": "Questo accesso è già stato ricevuto.",
  "oauth.callback.success": "Omnesis sta completando l’accesso.",
  "oauth.callback.deliveryFailed":
    "Omnesis non è riuscito a passare questo accesso al computer su cui gira la sorgente. Riprova da Omnesis.",

  // OAuth consent pages
  "oauth.consent.eyebrow": "Richiesta di accesso Omnesis",
  "oauth.consent.title": "Autorizza {clientName}",
  "oauth.consent.heading": "{clientName} vuole connettersi",
  "oauth.consent.intro":
    "{clientNameBold} è un nome dichiarato dal client. Verifica le destinazioni qui sotto prima di approvare. Questa pagina di autorizzazione temporanea non è abbinata come dispositivo.",
  "oauth.consent.factResource": "Risorsa MCP",
  "oauth.consent.factRedirects": "Reindirizza a",
  "oauth.consent.scanPrompt": "Scansiona con Omnesis su iPhone o Android",
  "oauth.consent.qrAria": "Scansiona per autorizzare nell'app mobile Omnesis",
  "oauth.consent.qrFallback":
    "Apri Omnesis e inserisci il codice di autorizzazione mostrato sotto.",
  "oauth.consent.qrUnavailable": "QR non disponibile. Inserisci invece il codice.",
  "oauth.consent.codePrompt":
    "Oppure apri il portale Omnesis o l'app mobile già autenticati e inserisci questo codice:",
  "oauth.consent.copyCodeAria": "Copia codice di autorizzazione",
  "oauth.consent.stepsHint":
    "Omnesis ti guiderà poi in tre passaggi: scegli cosa può fare questo client, scegli i suoi dati e la privacy, quindi rivedi e consenti.",
  "oauth.consent.expiresStatus":
    "Questa richiesta scade alle {expiresAt}. Puoi approvarla da {link}.",
  "oauth.consent.connectLinkText": "Impostazioni portale → Accesso → Connetti un agente",
  "oauth.consent.state.approved.title": "Approvata",
  "oauth.consent.state.approved.detail": "{clientName} può completare la connessione.",
  "oauth.consent.state.denied.title": "Rifiutata",
  "oauth.consent.state.denied.detail": "Non è stato condiviso nulla.",
  "oauth.consent.state.expired.title": "Scaduta",
  "oauth.consent.state.expired.detail": "Questa richiesta di autorizzazione è scaduta.",
  "oauth.consent.state.done.title": "Fatto",
  "oauth.consent.state.done.detail": "Puoi chiudere questa pagina.",
  "oauth.consent.gone.title": "Richiesta di autorizzazione non disponibile",
  "oauth.consent.gone.heading": "Questa richiesta non è più disponibile",
  "oauth.consent.gone.p1":
    "Le richieste di autorizzazione durano dieci minuti e ciascuna viene decisa una sola volta. Questa è scaduta oppure è già stata approvata o rifiutata, quindi il link e il relativo codice non funzioneranno più.",
  "oauth.consent.gone.p2":
    "Per connettere questo client, avvia di nuovo la connessione dal client stesso — mostrerà un nuovo codice — e approvalo da Omnesis sul telefono o da {link}.",
  "oauth.consent.finished.title": "Connessione completata",
  "oauth.consent.finished.heading": "Il client ha già completato la connessione",
  "oauth.consent.finished.body": "Puoi chiudere questa finestra.",

  // Startup page
  "startup.docTitle": "Avvio · Omnesis",
  "startup.titleStarting": "Il gateway si sta avviando",
  "startup.subtitleStarting": "La tua pagina si aprirà automaticamente quando sarà pronta.",
  "startup.titleFailed": "Impossibile avviare il gateway",
  "startup.subtitleFailed": "Controlla i log del servizio del gateway per i dettagli.",
  "startup.phaseFailed": "L'avvio richiede attenzione",
  "startup.summaryFailed": "Questa pagina si riconnetterà se il gateway viene riavviato.",
  "startup.titleStopping": "Il gateway si sta arrestando",
  "startup.subtitleStopping": "Chiusura sicura dei servizi.",
  "startup.phaseStopping": "Arresto servizi",
  "startup.summaryStopping": "In attesa che il gateway torni disponibile.",
  "startup.phaseReady": "Pronto",
  "startup.summaryReady": "Apertura della pagina…",
  "startup.cardAria": "Avanzamento avvio gateway",
  "startup.phaseInitial": "Avanzamento avvio",
  "startup.stepsAria": "Passaggi di avvio",
  "startup.summaryConnecting": "Connessione al gateway…",
  "startup.noscript":
    "Abilita JavaScript per vedere l'avanzamento in tempo reale, poi aggiorna per aprire la pagina.",
  "startup.state.pending": "In attesa",
  "startup.state.running": "In corso",
  "startup.state.succeeded": "Fatto",
  "startup.state.skipped": "Non necessario",
  "startup.state.failed": "Fallito",
  "startup.state.blocked": "Bloccato",
  "startup.state.upNext": "Prossimo",
  "startup.elapsed": "{duration} trascorsi",
  "startup.stepsComplete": "{completed} di {total} passaggi completati",
  "startup.stepsParallel": "{count} passaggi in esecuzione in parallelo.",
  "startup.migrationsCommitted": "{completed} di {total} migrazioni applicate",
  "startup.applyingMigration": " · applicazione migrazione {current}",
  "startup.reconnectingPhase": "Riconnessione al gateway",
  "startup.reconnectingWithSnapshot":
    "Mostrato l'ultimo stato di avvio confermato. In attesa di un nuovo aggiornamento…",
  "startup.reconnectingWithoutSnapshot":
    "In attesa dell'avanzamento di avvio del gateway. Questa pagina si riconnetterà automaticamente.",

  // Push notifications
  "push.deviceFallback": "Un dispositivo",
  "push.kind.ios": "Un dispositivo iOS",
  "push.kind.android": "Un dispositivo Android",
  "push.kind.collector": "Un collector",
  "push.kind.cli": "Un client a riga di comando",
  "push.kind.portal": "Un browser",
  "push.pairing.joinedTitle": "Nuovo dispositivo connesso",
  "push.pairing.joinedBody": "{device} si è connesso al gateway. Non sei tu? Tocca per rimuoverlo.",
  "push.pairing.requestTitle": "Sei tu?",
  "push.pairing.requestBody": "{device} vuole connettersi al gateway. Tocca per esaminare.",
  "push.certIncident.title": "Verifica di sicurezza necessaria",
  "push.certIncident.body":
    "Omnesis ha rilevato un certificato per il gateway che non ha richiesto. I nuovi dispositivi ora attendono la tua approvazione. Sul gateway, esegui omnesis cloud status per i dettagli.",
  "push.needsAuth.title": "Riautenticazione necessaria",
  "push.needsAuth.body": "Accedi di nuovo su {deviceName} per mantenere sincronizzato {principal}.",
  "push.sourcePerm.fallbackSource": "Sorgente mobile",
  "push.sourcePerm.fallbackDevice": "il dispositivo interessato",
  "push.sourcePerm.fallbackLabel": "Accesso permessi",
  "push.sourcePerm.fallbackImpact": "La raccolta dati è degradata.",
  "push.sourcePerm.fallbackRemediation": "Apri Omnesis per ripristinare l'accesso.",
  "push.sourcePerm.staleTitle": "Verifica sorgente scaduta",
  "push.sourcePerm.staleBody":
    "Nessuna verifica recente dei permessi di {sourceName} è arrivata dai dispositivi partecipanti. Apri Omnesis su {deviceName} o su un altro dispositivo partecipante per verificare l'accesso in background. Se un dispositivo non contribuisce più a questa sorgente, rimuovilo da Dispositivi abbinati.",
  "push.sourcePerm.title": "I permessi della sorgente richiedono attenzione",
  "push.sourcePerm.body": "{sourceName} su {deviceName} — {label}: {impact} {remediation}",
  "push.sourceStopped.title": "Una fonte non risponde più",
  "push.sourceStopped.body":
    "Omnesis non riesce a controllare del tutto {sources} su {deviceName} da più tempo del solito. Potrebbero mancare dati recenti.",
  "push.sourceStopped.holdingBody":
    "Omnesis non riesce a controllare del tutto {sources} su {deviceName} da più tempo del solito. In attesa: {watches}.",
  "push.quietDevice.title": "Usi ancora {deviceName}?",
  "push.quietDevice.body":
    "Non invia nulla da due settimane e Omnesis lo sta ancora aspettando. Apri Omnesis sul dispositivo per farlo aggiornare, oppure smetti di aspettarlo in Fonti.",
  "push.quietDevice.holdingBody":
    "Non invia nulla da due settimane e Omnesis lo sta ancora aspettando. In attesa: {watches}. Apri Omnesis sul dispositivo per farlo aggiornare, oppure smetti di aspettarlo in Fonti.",
  "push.privacy.title": "Revisione privacy necessaria",
  "push.privacy.body": "Apri Omnesis per esaminare una risposta.",
  "push.tailscale.waitingTitle": "Dispositivo in attesa di unirsi",
  "push.tailscale.waitingWhere": " su {machine}",
  "push.tailscale.waitingBody":
    "{name}{where} vuole unirsi tramite Tailscale. Tocca per esaminare.",
  "push.tailscale.joinedTitle": "Nuovo dispositivo aggiunto",
  "push.tailscale.joinedBody":
    "{name} si è unito al gateway tramite Tailscale. Non sei tu? Rimuovilo in Dispositivi.",
};
