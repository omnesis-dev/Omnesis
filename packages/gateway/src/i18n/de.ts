// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GatewayI18nKey } from "./en.js";

export const de: Record<GatewayI18nKey, string> = {
  "oauth.callback.headingSuccess": "Anmeldung empfangen",
  "oauth.callback.headingCancelled": "Anmeldung abgebrochen",
  "oauth.callback.headingError": "Die Anmeldung wurde nicht abgeschlossen",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "Sie können diese Seite schließen und zu Omnesis zurückkehren.",
  "oauth.callback.error.access_denied": "Es wurde nichts verbunden.",
  "oauth.callback.error.invalid_request":
    "Der OAuth-Anbieter hat die Anfrage als fehlerhaft abgelehnt.",
  "oauth.callback.error.invalid_client": "Die OAuth-Client-Zugangsdaten sind falsch konfiguriert.",
  "oauth.callback.error.invalid_grant": "Die Autorisierungsberechtigung wurde abgelehnt.",
  "oauth.callback.error.unauthorized_client":
    "Der OAuth-Client ist für diesen Grant-Typ nicht autorisiert.",
  "oauth.callback.error.unsupported_response_type":
    "Der OAuth-Anbieter unterstützt den angefragten Antworttyp nicht.",
  "oauth.callback.error.invalid_scope":
    "Die angefragten Berechtigungen wurden vom OAuth-Anbieter abgelehnt.",
  "oauth.callback.error.server_error": "Der OAuth-Anbieter hat einen internen Fehler gemeldet.",
  "oauth.callback.error.temporarily_unavailable":
    "Der OAuth-Anbieter ist vorübergehend nicht verfügbar.",
  "oauth.callback.error.generic":
    "Der OAuth-Anbieter hat einen Fehler gemeldet. Bitte versuchen Sie es aus der Omnesis-App erneut.",
  "oauth.callback.missingState":
    "Diese Seite wurde ohne Anmeldung geöffnet. Starten Sie die Anmeldung in Omnesis.",
  "oauth.callback.missingCode":
    "Der Anbieter hat Sie zurückgeschickt, ohne die Anmeldung abzuschließen. Starten Sie sie in Omnesis erneut.",
  "oauth.callback.flowNotFound":
    "Diese Anmeldung ist beendet oder abgelaufen. Starten Sie sie in Omnesis erneut.",
  "oauth.callback.answeredOnCollector":
    "Diese Anmeldung wird auf dem Rechner beantwortet, auf dem der Collector läuft, nicht hier.",
  "oauth.callback.alreadyUsed": "Diese Anmeldung wurde bereits empfangen.",
  "oauth.callback.success": "Omnesis schließt die Anmeldung ab.",
  "oauth.callback.deliveryFailed":
    "Omnesis konnte diese Anmeldung nicht an den Computer weitergeben, auf dem die Quelle läuft. Versuchen Sie es in Omnesis erneut.",
  "oauth.consent.eyebrow": "Omnesis-Zugriffsanfrage",
  "oauth.consent.title": "{clientName} autorisieren",
  "oauth.consent.heading": "{clientName} möchte sich verbinden",
  "oauth.consent.intro":
    "{clientNameBold} ist ein vom Client gemeldeter Name. Prüfen Sie vor dem Genehmigen die Ziele unten. Diese temporäre Autorisierungsseite ist nicht als Gerät gekoppelt.",
  "oauth.consent.factResource": "MCP-Ressource",
  "oauth.consent.factRedirects": "Leitet weiter an",
  "oauth.consent.scanPrompt": "Mit Omnesis auf dem iPhone oder Android-Gerät scannen",
  "oauth.consent.qrAria": "Zum Autorisieren in der Omnesis-App scannen",
  "oauth.consent.qrFallback": "Öffnen Sie Omnesis und geben Sie den Autorisierungscode unten ein.",
  "oauth.consent.qrUnavailable": "QR nicht verfügbar. Geben Sie stattdessen den Code ein.",
  "oauth.consent.codePrompt":
    "Oder öffnen Sie ein angemeldetes Omnesis-Portal oder die App und geben Sie diesen Code ein:",
  "oauth.consent.copyCodeAria": "Autorisierungscode kopieren",
  "oauth.consent.stepsHint":
    "Omnesis führt Sie dann durch drei Schritte: festlegen, was der Client darf, Daten und Datenschutz wählen, dann prüfen und erlauben.",
  "oauth.consent.expiresStatus":
    "Diese Anfrage läuft am {expiresAt} ab. Sie können sie unter {link} genehmigen.",
  "oauth.consent.connectLinkText": "Portal: Einstellungen → Zugriff → Agenten verbinden",
  "oauth.consent.state.approved.title": "Genehmigt",
  "oauth.consent.state.approved.detail": "{clientName} kann die Verbindung abschließen.",
  "oauth.consent.state.denied.title": "Abgelehnt",
  "oauth.consent.state.denied.detail": "Es wurde nichts geteilt.",
  "oauth.consent.state.expired.title": "Abgelaufen",
  "oauth.consent.state.expired.detail": "Diese Autorisierungsanfrage ist abgelaufen.",
  "oauth.consent.state.done.title": "Fertig",
  "oauth.consent.state.done.detail": "Sie können diese Seite schließen.",
  "oauth.consent.gone.title": "Autorisierungsanfrage nicht verfügbar",
  "oauth.consent.gone.heading": "Diese Anfrage ist nicht mehr verfügbar",
  "oauth.consent.gone.p1":
    "Autorisierungsanfragen gelten zehn Minuten, und jede wird nur einmal entschieden. Diese ist abgelaufen oder wurde bereits genehmigt oder abgelehnt, daher funktionieren Link und Code nicht mehr.",
  "oauth.consent.gone.p2":
    "Um diesen Client zu verbinden, starten Sie die Verbindung im Client neu – er zeigt dann einen neuen Code – und genehmigen Sie diesen in Omnesis auf Ihrem Telefon oder unter {link}.",
  "oauth.consent.finished.title": "Verbindung abgeschlossen",
  "oauth.consent.finished.heading": "Der Client hat die Verbindung bereits abgeschlossen",
  "oauth.consent.finished.body": "Sie können dieses Fenster schließen.",
  "startup.docTitle": "Wird gestartet · Omnesis",
  "startup.titleStarting": "Ihr Gateway wird gestartet",
  "startup.subtitleStarting": "Ihre Seite öffnet sich automatisch, sobald sie bereit ist.",
  "startup.titleFailed": "Ihr Gateway konnte nicht starten",
  "startup.subtitleFailed": "Details finden Sie in den Dienstprotokollen des Gateways.",
  "startup.phaseFailed": "Start braucht Aufmerksamkeit",
  "startup.summaryFailed": "Diese Seite verbindet sich neu, wenn das Gateway neu startet.",
  "startup.titleStopping": "Ihr Gateway wird beendet",
  "startup.subtitleStopping": "Dienste werden sicher beendet.",
  "startup.phaseStopping": "Dienste werden beendet",
  "startup.summaryStopping": "Warten auf die Rückkehr des Gateways.",
  "startup.phaseReady": "Bereit",
  "startup.summaryReady": "Ihre Seite wird geöffnet…",
  "startup.cardAria": "Startfortschritt des Gateways",
  "startup.phaseInitial": "Startfortschritt",
  "startup.stepsAria": "Startschritte",
  "startup.summaryConnecting": "Verbindung zu Ihrem Gateway wird hergestellt…",
  "startup.noscript":
    "Aktivieren Sie JavaScript, um den Startfortschritt live zu sehen, und laden Sie die Seite neu.",
  "startup.state.pending": "Wartet",
  "startup.state.running": "Läuft",
  "startup.state.succeeded": "Fertig",
  "startup.state.skipped": "Nicht nötig",
  "startup.state.failed": "Fehlgeschlagen",
  "startup.state.blocked": "Blockiert",
  "startup.state.upNext": "Als Nächstes",
  "startup.elapsed": "{duration} vergangen",
  "startup.stepsComplete": "{completed} von {total} Schritten abgeschlossen",
  "startup.stepsParallel": "{count} Schritte laufen parallel.",
  "startup.migrationsCommitted": "{completed} von {total} Migrationen übernommen",
  "startup.applyingMigration": " · Migration {current} wird angewendet",
  "startup.reconnectingPhase": "Verbindung zum Gateway wird wiederhergestellt",
  "startup.reconnectingWithSnapshot":
    "Letzter bestätigter Startzustand. Warten auf eine neue Aktualisierung…",
  "startup.reconnectingWithoutSnapshot":
    "Warten auf den Startfortschritt des Gateways. Diese Seite verbindet sich automatisch neu.",
  "push.deviceFallback": "Ein Gerät",
  "push.kind.ios": "Ein iOS-Gerät",
  "push.kind.android": "Ein Android-Gerät",
  "push.kind.collector": "Ein Collector",
  "push.kind.cli": "Ein Kommandozeilen-Client",
  "push.kind.portal": "Ein Browser",
  "push.pairing.joinedTitle": "Neues Gerät verbunden",
  "push.pairing.joinedBody":
    "{device} hat sich mit Ihrem Gateway verbunden. Nicht Sie? Zum Entfernen tippen.",
  "push.pairing.requestTitle": "Sind Sie das?",
  "push.pairing.requestBody":
    "{device} möchte sich mit Ihrem Gateway verbinden. Zum Prüfen tippen.",
  "push.certIncident.title": "Sicherheitsprüfung nötig",
  "push.certIncident.body":
    "Omnesis hat ein Zertifikat für Ihr Gateway gefunden, das es nicht angefordert hat. Neue Geräte warten jetzt auf Ihre Genehmigung. Führen Sie auf dem Gateway omnesis cloud status aus, um Details zu sehen.",
  "push.needsAuth.title": "Erneute Anmeldung nötig",
  "push.needsAuth.body":
    "Melden Sie sich auf {deviceName} erneut an, damit {principal} weiter synchronisiert.",
  "push.sourcePerm.fallbackSource": "Mobile Quelle",
  "push.sourcePerm.fallbackDevice": "dem betroffenen Gerät",
  "push.sourcePerm.fallbackLabel": "Berechtigungszugriff",
  "push.sourcePerm.fallbackImpact": "Die Datenerfassung ist eingeschränkt.",
  "push.sourcePerm.fallbackRemediation": "Öffnen Sie Omnesis, um den Zugriff zu reparieren.",
  "push.sourcePerm.staleTitle": "Quellenprüfung überfällig",
  "push.sourcePerm.staleBody":
    "Von keinem beitragenden Gerät kam kürzlich eine Berechtigungsprüfung für {sourceName}. Öffnen Sie Omnesis auf {deviceName} oder einem anderen beitragenden Gerät, um den Hintergrundzugriff zu prüfen. Trägt ein Gerät nicht mehr bei, entfernen Sie es aus den gekoppelten Geräten.",
  "push.sourcePerm.title": "Quellenberechtigung braucht Aufmerksamkeit",
  "push.sourcePerm.body": "{sourceName} auf {deviceName} — {label}: {impact} {remediation}",
  "push.sourceStopped.title": "Eine Quelle meldet sich nicht mehr",
  "push.sourceStopped.body":
    "Omnesis konnte {sources} auf {deviceName} seit ungewöhnlich langer Zeit nicht vollständig prüfen. Neuere Daten könnten fehlen.",
  "push.sourceStopped.holdingBody":
    "Omnesis konnte {sources} auf {deviceName} seit ungewöhnlich langer Zeit nicht vollständig prüfen. Darauf warten: {watches}.",
  "push.quietDevice.title": "Wird {deviceName} noch verwendet?",
  "push.quietDevice.body":
    "Das Gerät hat seit zwei Wochen nichts gesendet, und Omnesis wartet noch darauf. Öffne dort Omnesis, damit es aufholt, oder beende das Warten unter „Quellen“.",
  "push.quietDevice.holdingBody":
    "Das Gerät hat seit zwei Wochen nichts gesendet, und Omnesis wartet noch darauf. Darauf warten: {watches}. Öffne dort Omnesis, damit es aufholt, oder beende das Warten unter „Quellen“.",
  "push.privacy.title": "Datenschutzprüfung nötig",
  "push.privacy.body": "Öffnen Sie Omnesis, um eine Antwort zu prüfen.",
  "push.tailscale.waitingTitle": "Gerät wartet auf Beitritt",
  "push.tailscale.waitingWhere": " auf {machine}",
  "push.tailscale.waitingBody": "{name}{where} möchte über Tailscale beitreten. Zum Prüfen tippen.",
  "push.tailscale.joinedTitle": "Neues Gerät beigetreten",
  "push.tailscale.joinedBody":
    "{name} ist Ihrem Gateway über Tailscale beigetreten. Nicht Sie? Entfernen Sie es unter „Geräte“.",
};
