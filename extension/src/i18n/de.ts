// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ExtensionCatalog } from "./en.js";

export const de: ExtensionCatalog = {
  "safari.brandSub": "Safari-Erfassung",
  "safari.thisSite": "Diese Website",
  "safari.allSites": "Alle Websites",
  "safari.pauseHour": "Eine Stunde pausieren",
  "safari.pauseOpen": "Bis auf Weiteres pausieren",
  "safari.resume": "Erfassung fortsetzen",
  "safari.checking": "Wird geprüft…",
  "safari.unpairedHeadline": "Noch nicht verbunden",
  "safari.unpairedDetail":
    "Öffnen Sie die Omnesis-App und koppeln Sie sie mit Ihrem Gateway. In Safari gelesene Seiten werden dann in Ihrem Index gespeichert.",
  "safari.queuedWaiting": {
    one: "{count} Seite wartet auf den Versand.",
    other: "{count} Seiten warten auf den Versand.",
  },
  "safari.lastSavedAt": "Letzte Seite um {time} gespeichert.",
  "safari.waitingPolicyHeadline": "Warten auf Ihr Gateway",
  "safari.waitingPolicyDetail":
    "Nichts wird erfasst, bis {gatewayHost} seine Erfassungseinstellungen gesendet hat.",
  "safari.pausedHeadline": "Erfassung pausiert",
  "safari.pausedUntil": "Wird um {time} fortgesetzt.",
  "safari.pausedIndefinite": "Pausiert, bis Sie fortsetzen.",
  "safari.refusedHeadline": "Omnesis-App öffnen",
  "safari.refusedDetail":
    "Ihr Gateway hat die Verbindung von Safari abgelehnt. Das Öffnen der App verbindet sie neu; gelesene Seiten bleiben auf diesem Gerät.",
  "safari.unreachableHeadline": "Gateway nicht erreichbar",
  "safari.unreachableDetail":
    "Seiten bleiben auf diesem Gerät und werden gesendet, sobald {gatewayHost} wieder antwortet.",
  "safari.siteExcludedHeadline": "Diese Website wird nicht erfasst",
  "safari.connectedTo": "Verbunden mit {gatewayHost}.",
  "safari.blockedHeadline": "Auf dieser Website noch nicht erlaubt",
  "safari.blockedDetail":
    "Erlauben Sie Omnesis diese Website im Seitenmenü von Safari und laden Sie die Seite neu. Bis dahin wird hier nichts gelesen.",
  "safari.pageExcludedHeadline": "Diese Seite wird nicht erfasst",
  "safari.sensitiveFieldDetail": "Seiten mit Passwort-, Code- oder Kartenfeld werden nie gelesen.",
  "safari.capturingHeadline": "Gelesene Seiten werden gespeichert",
  "safari.includeSite": "Website wieder erfassen",
  "safari.excludeSite": "Website nicht erfassen",
  "safari.appNoAnswer": "Die Omnesis-App hat nicht geantwortet.",
  "chrome.brandSub": "Browser-Erfassung",
  "chrome.tellOmnesis": "Omnesis erzählen",
  "chrome.tellOmnesisShortcutMissing":
    "Omnesis erzählen · Kürzel in chrome://extensions/shortcuts zuweisen",
  "chrome.tellOmnesisShortcut": "Omnesis erzählen · {shortcut}",
  "chrome.yes": "Ja",
  "chrome.no": "Nein",
  "chrome.checking": "wird geprüft…",
  "chrome.sourceFallback": "Quelle",
  "chrome.pageFallback": "Seite",
  "chrome.noteFallback": "Notiz",
  "chrome.tryAgain": "Erneut versuchen",
  "chrome.workerUnavailable": "Hintergrunddienst nicht verfügbar",
  "chrome.workerShortUnavailable": "Dienst nicht verfügbar",
  "chrome.badge.notPaired": "Omnesis — nicht gekoppelt",
  "chrome.badge.rejected":
    "Omnesis — Seiten vom Gateway abgelehnt{reason}. Neu koppeln zum Beheben.",
  "chrome.badge.badScope":
    "Omnesis — Berechtigung der Kopplung veraltet oder unerwartet; neu koppeln, um nur write:web zu nutzen",
  "chrome.badge.missingHost":
    "Omnesis — HTTPS-Seitenzugriff fehlt; in den Kopplungseinstellungen erlauben",
  "chrome.badge.handoffDelayed":
    "Omnesis — Übergabe verzögert; neuer Versuch, solange die Seite offen ist",
  "chrome.badge.serverPaused": "Omnesis — Erfassung aus diesem Browser ist in Omnesis pausiert",
  "chrome.badge.serverRemoved":
    "Omnesis — die Browser-Quelle wurde in Omnesis entfernt; zum Fortsetzen neu koppeln",
  "chrome.badge.retry": "Omnesis — Upload für neuen Versuch behalten: {reason}",
  "chrome.badge.paused": "Omnesis — Erfassung pausiert",
  "chrome.badge.unreachable": "Omnesis — Gateway nicht erreichbar{queued}",
  "chrome.badge.unreachableQueued": "; {count} in Warteschlange",
  "chrome.badge.degraded": "Omnesis — Gateway-Prüfung ergebnislos{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — warten auf Erfassungseinstellungen des Gateways; noch wird nichts erfasst",
  "chrome.badge.queueCorruption":
    "Omnesis — beschädigte ausstehende Uploads verworfen; Erfassung läuft weiter",
  "chrome.badge.queueOverflow":
    "Omnesis — lokales Upload-Budget erreicht; ältere ausstehende Daten verworfen",
  "chrome.badge.failure": "Omnesis — ein Upload wurde verworfen: {reason}",
  "chrome.badge.queued": {
    one: "Omnesis — {count} Upload in Warteschlange",
    other: "Omnesis — {count} Uploads in Warteschlange",
  },
  "chrome.badge.ready": "Omnesis — erfassungsbereit",
  "chrome.warn.gatewayVersion":
    "Dieses Gateway ({gatewayVersion}) erfüllt die Anforderungen dieser Erweiterung ({floor}) nicht. Aktualisieren Sie das Gateway.",
  "chrome.warn.rejected":
    "Seiten werden vom Gateway abgelehnt: {reason}. Koppeln Sie diesen Browser neu, um sein Token zu erneuern.",
  "chrome.warn.missingWriteScope": "Token hat nicht die nötige Schreibberechtigung",
  "chrome.warn.badScope":
    "Die Kopplung dieses Browsers hat eine veraltete oder unerwartete Berechtigung statt nur write:web. Neu koppeln.",
  "chrome.warn.missingHost":
    "Chrome erlaubt Omnesis nicht, HTTPS-Seiten zu beobachten. Erlauben Sie den HTTPS-Seitenzugriff in den Kopplungseinstellungen.",
  "chrome.warn.handoffDelayed":
    "Die Übergabe ist verzögert. Omnesis versucht es erneut; lassen Sie die Seite offen.",
  "chrome.warn.serverPaused":
    "Die Erfassung aus diesem Browser ist in Omnesis pausiert. Setzen Sie dort die Browser-Quelle fort.",
  "chrome.warn.serverRemoved":
    "Omnesis erfasst aus diesem Browser nichts mehr – die Browser-Quelle wurde entfernt. Koppeln Sie diesen Browser neu.",
  "chrome.warn.retryDoc":
    "Seiten-Upload fehlgeschlagen: {reason}. Er wird behalten und automatisch wiederholt.",
  "chrome.warn.retryVisit":
    "Upload der Besuchsstatistik fehlgeschlagen: {reason}. Er wird behalten und automatisch wiederholt.",
  "chrome.warn.unreachable":
    "Das Gateway ist gerade nicht erreichbar – Erfassungen werden eingereiht und später synchronisiert.",
  "chrome.warn.degraded":
    "Das Gateway hat geantwortet, aber die Zustandsprüfung war ergebnislos{reason}. Omnesis prüft automatisch erneut.",
  "chrome.warn.waitingPolicy":
    "Die Erfassungseinstellungen wurden noch nicht vom Gateway geladen. Bis dahin wird nichts erfasst; Omnesis versucht es weiter.",
  "chrome.warn.queueCorruptionUnknown":
    "Gespeicherte ausstehende Uploads waren beschädigt und mussten zurückgesetzt werden. Neue Seiten werden weiter synchronisiert.",
  "chrome.warn.queueCorruptionCount": {
    one: "{count} beschädigter ausstehender Upload wurde verworfen. Neue Seiten werden weiter synchronisiert.",
    other:
      "{count} beschädigte ausstehende Uploads wurden verworfen. Neue Seiten werden weiter synchronisiert.",
  },
  "chrome.warn.queueOverflow":
    "Das lokale Upload-Budget wurde erreicht. Verworfen: {docs} und {visits}; die Erfassung läuft weiter.",
  "chrome.warn.queueOverflowDocs": {
    one: "{count} Seiten-Upload",
    other: "{count} Seiten-Uploads",
  },
  "chrome.warn.queueOverflowVisits": {
    one: "{count} Upload der Besuchsstatistik",
    other: "{count} Uploads der Besuchsstatistik",
  },
  "chrome.warn.failureDoc": {
    one: "{count} Seiten-Upload wurde verworfen: {reason}.",
    other: "{count} Seiten-Uploads wurden verworfen: {reason}.",
  },
  "chrome.warn.failureVisit": {
    one: "{count} Upload der Besuchsstatistik wurde verworfen: {reason}.",
    other: "{count} Uploads der Besuchsstatistik wurden verworfen: {reason}.",
  },
  "chrome.page.excl.excluded-domain": "Ausgeschlossen – Website steht auf Ihrer Liste",
  "chrome.page.excl.owned-domain": "Von anderer Quelle abgedeckt",
  "chrome.page.excl.built-in-domain": "Mail-, Messenger- oder Passwort-Website",
  "chrome.page.excl.skipped-path": "Anmelde-, Zahlungs- oder Zugangsdatenseite",
  "chrome.page.excl.sensitive-field": "Passwort-, Code- oder Kartenfeld auf dieser Seite",
  "chrome.page.excl.gateway-host": "Das ist Ihr Omnesis-Gateway",
  "chrome.page.excl.removed-page": "Aus Ihrem Index gelöscht",
  "chrome.page.excl.invalid-url": "Nicht geeignet",
  "chrome.page.excl.paused": "Erfassung pausiert",
  "chrome.page.excl.no-policy": "Warten auf Einstellungen",
  "chrome.page.excl.unpaired": "Nicht gekoppelt",
  "chrome.page.excl.fallback": "Durch Einstellungen ausgeschlossen",
  "chrome.page.accessMissing": "Zugriff nicht erlaubt",
  "chrome.page.checkFailed": "Prüfung fehlgeschlagen",
  "chrome.page.unavailable": "Nicht verfügbar",
  "chrome.page.ineligible": "Nicht geeignet",
  "chrome.page.watching": "Verbunden (5 s Verweildauer)",
  "chrome.page.checking": "Eignung wird geprüft",
  "chrome.page.handoffDelayed": "Übergabe verzögert – neuer Versuch",
  "chrome.page.notAttached": "Nicht beobachtet – Seite neu laden",
  "chrome.page.notAttachedWarn":
    "Omnesis beobachtet diese bereits offene Seite nicht. Laden Sie sie neu, um die Erfassung zu aktivieren.",
  "chrome.popup.connectIntro":
    "Speichern Sie gelesene Seiten in Ihrem privaten Index. Verbinden Sie sich per Kopplungscode oder Omnesis-Konto.",
  "chrome.popup.ackWarning": "Verlusthinweis ausblenden",
  "chrome.popup.connectBrowser": "Browser verbinden",
  "chrome.popup.settings": "Einstellungen",
  "chrome.popup.reviewConnection": "Verbindung prüfen",
  "chrome.popup.labelGateway": "Gateway",
  "chrome.popup.labelPending": "Ausstehende Uploads",
  "chrome.popup.labelCurrentPage": "Aktuelle Seite",
  "chrome.popup.labelLastSync": "Zuletzt synchronisierte Seite",
  "chrome.popup.connectionDetails": "Verbindungsdetails",
  "chrome.popup.labelChecked": "Gateway geprüft",
  "chrome.popup.labelPaired": "Gekoppelt",
  "chrome.popup.labelScope": "Darf Seiten indexieren",
  "chrome.popup.excludeHint":
    "Ausgeschlossene Domains und Pausen gelten für alle mit diesem Gateway gekoppelten Browser.",
  "chrome.popup.screenshotsLabel": "Screenshot jeder Seite speichern",
  "chrome.popup.screenshotsHint":
    "Der sichtbare Teil der Seite, für alle gekoppelten Browser. Screenshots werden nicht wie Text geschwärzt; jeder wird mit seiner Seite gelöscht.",
  "chrome.popup.screenshotsNotAllowed": "Chrome hat diesem Browser noch keine Screenshots erlaubt.",
  "chrome.popup.allowScreenshots": "Screenshots erlauben",
  "chrome.popup.recentSummary": "Kürzlich synchronisierte Seiten",
  "chrome.popup.justNow": "gerade eben",
  "chrome.popup.minutesAgo": "vor {count} Min.",
  "chrome.popup.hoursAgo": "vor {count} Std.",
  "chrome.popup.daysAgo": "vor {count} T",
  "chrome.popup.resumesInMin": "weiter in {min} Min.",
  "chrome.popup.resumesInHr": "weiter in {hr} Std.{minPart}",
  "chrome.popup.controlFailedWarn":
    "Die Steuerung hat den Hintergrunddienst nicht erreicht. Laden Sie die Erweiterung neu und versuchen Sie es erneut.",
  "chrome.popup.stateControlFailed": "Steuerung fehlgeschlagen",
  "chrome.popup.checkFailedWarn":
    "Die Hintergrundprüfung ist fehlgeschlagen. Laden Sie die Erweiterung unter chrome://extensions neu.",
  "chrome.popup.stateCheckFailed": "Prüfung fehlgeschlagen",
  "chrome.popup.pausedAll": "Erfassung in allen gekoppelten Browsern pausiert",
  "chrome.popup.pausedAllUntil": "Erfassung in allen gekoppelten Browsern pausiert — {resumesIn}",
  "chrome.popup.resumeCapturing": "Erfassung fortsetzen",
  "chrome.popup.pauseAllLabel": "Erfassung in allen gekoppelten Browsern pausieren",
  "chrome.popup.pause1h": "1 Stunde",
  "chrome.popup.pause1d": "1 Tag",
  "chrome.popup.pauseIndef": "Bis auf Weiteres",
  "chrome.popup.stateNotCapturing": "Keine Erfassung",
  "chrome.popup.hostExcluded": "{host} ist ausgeschlossen.",
  "chrome.popup.excludeHost": "{host} ausschließen",
  "chrome.popup.excludeFailed": "{host} konnte nicht ausgeschlossen werden: {error}",
  "chrome.popup.viaRelay": "über das Omnesis-Relay",
  "chrome.popup.stateUnpaired": "Nicht gekoppelt",
  "chrome.popup.statePaused": "Pausiert",
  "chrome.popup.stateNotSyncing": "Keine Synchronisierung",
  "chrome.popup.stateSyncing": "Synchronisiert",
  "chrome.popup.stateReady": "Bereit",
  "chrome.options.docTitle": "Omnesis — Browsereinstellungen",
  "chrome.options.titlePaired": "Browsereinstellungen",
  "chrome.options.titleSetup": "Browser-Erfassung einrichten",
  "chrome.options.titleConnect": "Mit Omnesis verbinden",
  "chrome.options.descPaired": "Verbindung und Erfassung dieses Browsers verwalten.",
  "chrome.options.descSetup":
    "Wählen Sie einen Profilnamen und bestätigen Sie, was dieser Browser erfassen darf.",
  "chrome.options.descConnect":
    "Erstellen Sie einen Kopplungscode für die Browser-Erweiterung unter Einstellungen → Geräte auf Ihrem Gateway.",
  "chrome.options.tailscaleTitle": "Nutzen Sie Tailscale?",
  "chrome.options.tailscaleP1":
    "Das sieht nach einer Tailscale-Adresse aus. Für ein privates Gateway installieren oder öffnen Sie Tailscale auf diesem Computer und verbinden sich mit demselben Tailscale-Netzwerk wie Ihr Gateway. Versuchen Sie es dann mit demselben Kopplungscode erneut.",
  "chrome.options.tailscaleInstall": "Tailscale installieren",
  "chrome.options.tailscaleP2":
    "Wenn es weiter fehlschlägt, prüfen Sie, ob das Gateway online ist und Chrome seinem HTTPS-Zertifikat vertraut.",
  "chrome.options.connectedToPrefix": "Verbunden mit ",
  "chrome.options.captureOnly": "Nur Browser-Erfassung",
  "chrome.options.captureScopePrefix": "Erfassungsumfang: ",
  "chrome.options.chromeNotWatching": "Chrome erlaubt Omnesis nicht, HTTPS-Seiten zu beobachten.",
  "chrome.options.grantHttps": "HTTPS-Seitenzugriff erlauben",
  "chrome.options.unpair": "Entkoppeln",
  "chrome.options.connectManualAria": "Mit Kopplungscode verbinden",
  "chrome.options.wherePairingCode": "Wo gibt es einen Kopplungscode?",
  "chrome.options.wherePairingCodePrefix":
    "Erstellen Sie einen im Portal Ihres Gateways oder führen Sie aus: ",
  "chrome.options.gatewayUrlLabel": "Gateway-URL",
  "chrome.options.gatewayUrlHint":
    "Verwenden Sie einen HTTPS-Hostnamen, dem der Browser vertraut. IP-Adressen und nicht vertrauenswürdige Zertifikate werden nicht unterstützt.",
  "chrome.options.pairingCodeLabel": "Kopplungscode",
  "chrome.options.pairingCodePlaceholder": "10-stelliger Code",
  "chrome.options.continue": "Weiter",
  "chrome.options.connectAccountAria": "Mit Omnesis-Konto verbinden",
  "chrome.options.haveAccount": "Sie haben ein Omnesis-Konto?",
  "chrome.options.accountHint":
    "Konten gibt es nur auf Einladung. Melden Sie sich mit Google oder einem Passkey an.",
  "chrome.options.signIn": "Bei Omnesis anmelden",
  "chrome.options.chooseGateway": "Gateway wählen",
  "chrome.options.verifyDevicePrompt":
    "Öffnen Sie Omnesis auf einem bereits genutzten Gerät und genehmigen Sie diesen Browser nur, wenn der Code übereinstimmt:",
  "chrome.options.waitingApproval": "Warten auf Ihre Genehmigung…",
  "chrome.options.codesMatch": "Codes stimmen überein – weiter",
  "chrome.options.cancelSignIn": "Anmeldung abbrechen",
  "chrome.options.keepTabOpen":
    "Lassen Sie diesen Tab offen, bis die Einrichtung abgeschlossen ist.",
  "chrome.options.profileNameTitle": "Name dieses Chrome-Profils",
  "chrome.options.profileLabelInput": "Profilname",
  "chrome.options.profilePlaceholder": "Chrome Arbeit",
  "chrome.options.profileHint":
    "Wird bei Seiten aus diesem Chrome-Profil angezeigt. Beispiel: Chrome Arbeit, Chrome Privat.",
  "chrome.options.profileMissing":
    "Vergeben Sie einen Namen, damit Omnesis weiß, welches Chrome-Profil eine Seite erfasst hat.",
  "chrome.options.saveProfileName": "Profilnamen speichern",
  "chrome.options.disclosureTitle": "Browser-Erfassung",
  "chrome.options.disclosureP1":
    "Omnesis erfasst den lesbaren Inhalt, die URL und den Titel gelesener HTTPS-Seiten sowie Besuchszeiten, Verweildauer im Fokus und den Namen dieses Chrome-Profils. Das kann auch Seiten umfassen, bei denen Sie angemeldet sind. Erfasstes geht nur an das von Ihnen gewählte Gateway.",
  "chrome.options.disclosureP2":
    "Seiten-Screenshots sind aus, solange sie nicht in den Einstellungen aktiviert werden. Dann wird der sichtbare Teil jeder erfassten Seite ungeschwärzt gespeichert.",
  "chrome.options.disclosureP3Prefix":
    "Inkognito-Fenster, Anmeldeseiten und ausgeschlossene Websites werden nie erfasst. Sie können jederzeit pausieren, Websites ausschließen oder entkoppeln.",
  "chrome.options.privacyPolicy": "Datenschutzerklärung",
  "chrome.options.storageSummary": "Speicherung und Datenschutz",
  "chrome.options.storageBody":
    "Die Erfassung beginnt, nachdem eine Seite mindestens fünf Sekunden im Fokus war. Erfasstes wartet in einer begrenzten lokalen Warteschlange. Gateway-Zugangsdaten, die feste Geräte-ID des Browsers, die Warteschlange und der jüngste Zustellstatus liegen lokal in diesem Chrome-Profil. Erfassungseinstellungen, auch Screenshots, liegen auf Ihrem Gateway und gelten für alle gekoppelten Browser.",
  "chrome.options.captureConsent":
    "Ich habe das verstanden und möchte die Browser-Erfassung starten.",
  "chrome.options.startCapturing": "Erfassung starten",
  "chrome.options.back": "Zurück",
  "chrome.options.unpairedAccessWarn":
    "Der Seitenzugriff in Chrome ist noch erlaubt, die Erfassung ist aber ohne Kopplung inaktiv.",
  "chrome.options.removeHttpsAccess": "HTTPS-Seitenzugriff entfernen",
  "chrome.options.excludedSitesTitle": "Ausgeschlossene Websites",
  "chrome.options.excludedSitesDesc":
    "Diese Websites werden nie erfasst. Subdomains sind eingeschlossen, und die Ausschlüsse gelten für alle mit diesem Gateway verbundenen Browser.",
  "chrome.options.addDomainLabel": "Domain hinzufügen",
  "chrome.options.exclusionPurge": "Auch bereits erfasste Seiten dieser Domain löschen",
  "chrome.options.excludeDomainBtn": "Domain ausschließen",
  "chrome.options.exclusionsEmpty": "Noch keine Domains ausgeschlossen.",
  "chrome.options.exclusionsUnpaired":
    "Koppeln Sie diesen Browser, um die gemeinsamen Ausschlüsse Ihrer Browser zu verwalten.",
  "chrome.options.exclusionsLoading":
    "Die Erfassungseinstellungen wurden noch nicht vom Gateway geladen.",
  "chrome.options.screenshotsTitle": "Seiten-Screenshots",
  "chrome.options.screenshotsDesc":
    "Wenn aktiv, speichert jeder mit Ihrem Gateway gekoppelte Browser zusätzlich einen Screenshot des sichtbaren Teils jeder erfassten Seite, den Omnesis als Seitenvorschau zeigt. Screenshots werden nicht wie erfasster Text geschwärzt: Alles auf dem Bildschirm ist im Bild. Ein Screenshot wird mit seiner Seite gelöscht. Aus, sofern Sie es nicht einschalten. Chrome erlaubt Screenshots nur mit Zugriff auf alle Websites, daher fragt Chrome beim Einschalten in diesem Browser danach; jeder andere gekoppelte Browser fragt hier einmal.",
  "chrome.options.allowScreenshotsBrowser": "Screenshots in diesem Browser erlauben",
  "chrome.options.setupGateway": "Gateway: {url}",
  "chrome.options.accountConsentError":
    "Lesen Sie die Hinweise zur Erfassung und bestätigen Sie den Start der Browser-Erfassung.",
  "chrome.options.signInFailed": "Anmeldung fehlgeschlagen: {error}",
  "chrome.options.connectingGateway": "Verbindung mit {name} wird hergestellt…",
  "chrome.options.approveBrowserInfo":
    "Genehmigen Sie diesen Browser auf einem bereits genutzten Gerät.",
  "chrome.options.approvedConfirmCode":
    "Genehmigt. Bestätigen Sie, dass dies der Code ist, den Sie auf dem anderen Gerät verglichen haben.",
  "chrome.options.confirmCodesMatched":
    "Bestätigen Sie die Übereinstimmung der Codes, um die Verbindung abzuschließen.",
  "chrome.options.signInWindowInfo":
    "Melden Sie sich im Omnesis-Fenster mit Google oder einem Passkey an.",
  "chrome.options.noGatewaysError":
    "Dieses Konto hat keine Gateways. Verbinden Sie Ihr Gateway mit diesem Omnesis-Konto und versuchen Sie es erneut.",
  "chrome.options.gatewayOnline": "Online",
  "chrome.options.gatewayOffline": "Offline",
  "chrome.options.chooseGatewayInfo":
    "Wählen Sie das Gateway, mit dem dieser Browser verbunden werden soll.",
  "chrome.options.chooseCaptureSettings":
    "Wählen Sie Ihre Erfassungseinstellungen, um die Verbindung abzuschließen.",
  "chrome.options.couldNotContinue": "Fortfahren nicht möglich: {error}",
  "chrome.options.enterPairingCode": "Geben Sie den Kopplungscode Ihres Gateways ein.",
  "chrome.options.enterProfileName": "Geben Sie den Namen dieses Chrome-Profils ein.",
  "chrome.options.profileNameTooLong": "Der Name des Chrome-Profils ist zu lang.",
  "chrome.options.startingCapture": "Browser-Erfassung wird gestartet…",
  "chrome.options.pairedGrantBelow": "{warning}. Erlauben Sie unten den HTTPS-Seitenzugriff.",
  "chrome.options.pairedDone": "Gekoppelt. Sie können diese Seite schließen.",
  "chrome.pairing.wrongKind":
    "Dieser Code ist für eine andere Geräteart. Öffnen Sie in Omnesis „Quellen“, fügen Sie „Web Pages“ hinzu, um einen Code für diesen Browser zu erhalten, und geben Sie ihn hier ein.",
  "chrome.options.couldNotStartCapture": "Erfassung konnte nicht gestartet werden: {error}",
  "chrome.options.setupCancelled":
    "Einrichtung abgebrochen. Wählen Sie erneut, wie Sie sich verbinden möchten.",
  "chrome.options.couldNotLoadConnection":
    "Verbindungseinstellungen konnten nicht geladen werden: {error}",
  "chrome.options.profileSaved": "Name des Chrome-Profils gespeichert.",
  "chrome.options.couldNotSaveProfile": "Profilname konnte nicht gespeichert werden: {error}",
  "chrome.options.unpairPermWarn":
    "Entkoppelt, aber Chrome konnte den Seitenzugriff nicht entfernen: {warning}. Entfernen Sie ihn in den Website-Zugriffseinstellungen der Erweiterung.",
  "chrome.options.unpairedOk":
    "Entkoppelt. Die Erweiterung sendet nichts mehr, bis Sie erneut koppeln.",
  "chrome.options.unpairFailed": "Entkoppeln fehlgeschlagen: {error}",
  "chrome.options.revokePermWarn":
    "Chrome konnte den Seitenzugriff nicht entfernen: {warning}. Entfernen Sie ihn in den Website-Zugriffseinstellungen der Erweiterung.",
  "chrome.options.httpsRemoved": "HTTPS-Seitenzugriff entfernt.",
  "chrome.options.couldNotRemoveAccess": "Seitenzugriff konnte nicht entfernt werden: {error}",
  "chrome.options.httpsGranted":
    "HTTPS-Seitenzugriff erlaubt. Laden Sie bereits offene Seiten neu, damit sie beobachtet werden.",
  "chrome.options.couldNotGrantAccess": "Seitenzugriff konnte nicht erlaubt werden: {error}",
  "chrome.options.removeBtn": "Entfernen",
  "chrome.options.couldNotUpdateExclusions":
    "Ausschlüsse konnten nicht aktualisiert werden: {error}",
  "chrome.options.domainNoLongerExcluded":
    "{domain} ist in keinem gekoppelten Browser mehr ausgeschlossen.",
  "chrome.options.invalidDomain": '"{value}" ist keine gültige Domain.',
  "chrome.options.domainExcludedPurged": {
    one: "{domain} ist in allen gekoppelten Browsern ausgeschlossen; {count} erfasste Seite gelöscht.",
    other:
      "{domain} ist in allen gekoppelten Browsern ausgeschlossen; {count} erfasste Seiten gelöscht.",
  },
  "chrome.options.domainExcluded": "{domain} ist in allen gekoppelten Browsern ausgeschlossen.",
  "chrome.options.signInCancelled":
    "Anmeldung abgebrochen. Schließen Sie das Anmeldefenster, falls es noch offen ist.",
  "chrome.options.couldNotLoadSettings":
    "Erweiterungseinstellungen konnten nicht geladen werden: {error}. Laden Sie die Erweiterung und diese Seite neu und versuchen Sie es erneut.",
  "chrome.actions.couldNotSavePairing": "die Erweiterung konnte die Kopplung nicht speichern",
  "chrome.actions.couldNotSaveProfile": "die Erweiterung konnte den Profilnamen nicht speichern",
  "chrome.actions.couldNotActivateCapture":
    "die Erweiterung konnte die Seitenerfassung nicht aktivieren",
  "chrome.screenshots.hintUnpaired":
    "Koppeln Sie diesen Browser, um diese Einstellung für Ihre Browser zu ändern.",
  "chrome.screenshots.hintUnsupported":
    "Ihr Gateway braucht ein Update, bevor Seiten-Screenshots aktiviert werden können.",
  "chrome.screenshots.hintUnavailable":
    "Ihr Gateway kann derzeit keine Screenshots speichern, daher werden keine erstellt.",
  "chrome.screenshots.hintNeedPermission":
    "Screenshots sind für Ihre Browser aktiviert, aber Chrome hat sie diesem Browser nicht erlaubt.",
  "chrome.screenshots.hintDefault":
    "Diese Einstellung gilt für alle mit diesem Gateway gekoppelten Browser. Chrome fragt in jedem nach der Erlaubnis für Screenshots.",
  "chrome.screenshots.allowOk": "Dieser Browser erstellt jetzt Seiten-Screenshots.",
  "chrome.screenshots.allowDenied": "Chrome hat Screenshots in diesem Browser nicht erlaubt.",
  "chrome.screenshots.toggleDenied":
    "Chrome hat Screenshots in diesem Browser nicht erlaubt, daher wurden sie nicht aktiviert.",
  "chrome.screenshots.couldNotChange": "Screenshots konnten nicht geändert werden: {error}",
  "chrome.screenshots.enabledOk":
    "Jeder gekoppelte Browser speichert jetzt einen Screenshot jeder erfassten Seite.",
  "chrome.screenshots.disabledOk":
    "Gekoppelte Browser speichern keine Screenshots mehr. Gespeicherte bleiben bei ihren Seiten.",
  "chrome.find.brandSub": "Persönlicher Index",
  "chrome.find.inputAria": "In Omnesis finden",
  "chrome.find.inputPlaceholder": "Wonach suchen Sie?",
  "chrome.find.searchAria": "Suchen",
  "chrome.find.agentSearchAria": "Im Agentenmodus suchen",
  "chrome.find.opening": "Suche wird geöffnet…",
  "chrome.find.openSettings": "Einstellungen öffnen",
  "chrome.find.agentAuto": "Agentenmodus automatisch aktiviert",
  "chrome.find.agentRequested": "Agentenmodus aktiviert",
  "chrome.find.resultsAria": "Suchergebnisse",
  "chrome.find.footerHint": "↑ ↓ zum Wählen · Eingabe öffnet · Strg / ⌘ + Eingabe für neue Kopie.",
  "chrome.find.couldNotOpenResult": "Dieses Ergebnis konnte nicht geöffnet werden",
  "chrome.find.unavailableGateway": "Die Suche ist auf diesem Gateway nicht verfügbar.",
  "chrome.find.unavailable":
    "Die Suche ist nicht verfügbar. Prüfen Sie die Gateway-Verbindung und den Experimentalmodus.",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Ihr Omnesis wird durchsucht…",
  "chrome.find.interrupted":
    "Die Suche wurde unterbrochen. Ergebnisse bleiben erhalten; suchen Sie erneut, um fortzufahren.",
  "chrome.find.emptyPrompt": "Finden Sie etwas wieder.",
  "chrome.find.notSavedPressEnter":
    "Diese Suche ist nicht mehr im Browser gespeichert. Drücken Sie die Eingabetaste, um erneut zu suchen.",
  "chrome.find.pressEnter": "Zum Suchen Eingabetaste drücken.",
  "chrome.find.noResults": "Keine Browser-Links gefunden. Versuchen Sie eine andere Suche.",
  "chrome.find.resultsSummary": {
    one: "{count} Ergebnis · ↑ ↓ zum Wählen · Eingabe öffnet",
    other: "{count} Ergebnisse · ↑ ↓ zum Wählen · Eingabe öffnet",
  },
  "chrome.find.openTabBadge": "Offener Tab",
  "chrome.find.fromEvidence": "Aus {titles}",
  "chrome.find.gatewayUnavailable": "Gateway nicht verfügbar",
  "chrome.find.searchFailed": "Suche fehlgeschlagen",
  "chrome.find.searchFailedRetry": "Suche fehlgeschlagen. Versuchen Sie es erneut.",
  "chrome.notes.opening": "Ihre Notiz wird geöffnet…",
  "chrome.notes.newNoteBtn": "Neue Notiz",
  "chrome.notes.editSavedLabel": "Gespeicherte Notiz bearbeiten",
  "chrome.notes.originalAttachedHint":
    "Ursprüngliche Seite und markierte Stelle bleiben angehängt.",
  "chrome.notes.saveChanges": "Änderungen speichern",
  "chrome.notes.discardChanges": "Änderungen verwerfen",
  "chrome.notes.editsKeptHint":
    "Strg / ⌘ + Eingabe zum Speichern. Änderungen bleiben in diesem Browser.",
  "chrome.notes.selectedPassage": "Markierte Stelle",
  "chrome.notes.yourNote": "Ihre Notiz",
  "chrome.notes.notePlaceholder": "Was möchten Sie sich merken?",
  "chrome.notes.saveToOmnesis": "In Omnesis speichern",
  "chrome.notes.discardDraft": "Entwurf verwerfen",
  "chrome.notes.draftsKeptHint":
    "Strg / ⌘ + Eingabe zum Speichern. Entwürfe bleiben in diesem Browser.",
  "chrome.notes.unsupported":
    "„Omnesis erzählen“ ist auf diesem Gateway nicht verfügbar. Ihr Entwurf bleibt erhalten.",
  "chrome.notes.disabled":
    "„Omnesis erzählen“ ist nicht verfügbar. Prüfen Sie Gateway-Verbindung und Experimentalmodus. Ihr Entwurf bleibt erhalten.",
  "chrome.notes.pendingSync": {
    one: "{count} Notiz wartet auf die Synchronisierung. Sicher in diesem Browser gespeichert.",
    other: "{count} Notizen warten auf die Synchronisierung. Sicher in diesem Browser gespeichert.",
  },
  "chrome.notes.saved": "In Omnesis gespeichert.",
  "chrome.notes.writePrompt": "Schreiben Sie eine Notiz zu dieser Seite.",
  "chrome.notes.editUnsent": "Ungesendete Notiz bearbeiten: {title}",
  "chrome.notes.reopenFailed": "Ihre ungesendete Notiz konnte nicht erneut geöffnet werden.",
  "chrome.notes.extensionUnavailable":
    "Die Erweiterung ist nicht verfügbar. Öffnen Sie dieses Panel erneut.",
  "chrome.notes.charsOver": "{count} Zeichen über dem Limit. Kürzen Sie Notiz oder Zitat.",
  "chrome.notes.charsLeft": "Noch {count} Zeichen, inklusive Seite und Zitat",
  "chrome.notes.draftNotSaved":
    "Der Entwurf konnte nicht gespeichert werden. Lassen Sie das Panel offen und versuchen Sie es erneut.",
  "chrome.notes.draftDiscarded":
    "Entwurf verworfen. Neue Notiz über Kürzel, Seitenmenü oder Popup beginnen.",
  "chrome.notes.draftNotDiscarded": "Ihr Entwurf wurde nicht verworfen.",
  "chrome.notes.notSavedDraftKept":
    "Ihre Notiz wurde nicht gespeichert. Ihr Entwurf bleibt erhalten.",
  "chrome.notes.notSentDraftKept": "Ihre Notiz wurde nicht gesendet. Ihr Entwurf bleibt erhalten.",
  "chrome.notes.savedOnPage": "Gespeicherte Notizen zu dieser Seite",
  "chrome.notes.editKeptRetry": "Ihre Änderung bleibt erhalten. Versuchen Sie es erneut.",
  "chrome.notes.savedUnavailable":
    "Gespeicherte Notizen sind nicht verfügbar. Ihre Änderung bleibt erhalten.",
  "chrome.notes.editBrowserSaveFailed":
    "Ihre Änderung konnte nicht im Browser gespeichert werden. Lassen Sie das Panel offen und versuchen Sie es erneut.",
  "chrome.notes.changesSaved": "Änderungen in Omnesis gespeichert.",
  "chrome.notes.editNotSent": "Ihre Änderung wurde nicht gesendet. Versuchen Sie es erneut.",
  "chrome.notes.newNoteConnectFailed":
    "Eine neue Notiz konnte nicht geöffnet werden. Prüfen Sie die Gateway-Verbindung und versuchen Sie es erneut.",
  "chrome.notes.newNoteFailed":
    "Eine neue Notiz konnte nicht geöffnet werden. Versuchen Sie es erneut.",
  "chrome.notes.unpairCheckError":
    "Ungesendete Notizen konnten nicht geprüft werden. Versuchen Sie das Entkoppeln erneut.",
  "chrome.notes.unpairConfirm":
    "Beim Entkoppeln werden Entwürfe, nicht gespeicherte Änderungen und ungesendete Notizen dieses Browsers gelöscht. Gespeicherte Notizen bleiben in Omnesis. Entkoppeln?",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "Anmeldung wird abgeschlossen…",
  "chrome.signIn.finishingDetail": "Omnesis verbindet Ihr Konto.",
  "chrome.signIn.slow": "Zurück zu Omnesis",
  "chrome.signIn.slowDetail": "Die Anmeldung wurde übergeben. Der Omnesis-Tab zeigt das Ergebnis.",
  "chrome.signIn.done": "Angemeldet",
  "chrome.signIn.closeTab": "Sie können diesen Tab schließen.",
  "chrome.signIn.refused": "Anmeldung abgelehnt",
  "chrome.signIn.failed": "Die Anmeldung wurde nicht abgeschlossen",
  "chrome.signIn.retryDetail":
    "Gehen Sie zum Omnesis-Tab zurück, um es erneut zu versuchen. Sie können diesen Tab schließen.",
  "chrome.signIn.over": "Diese Anmeldung ist beendet",
};
