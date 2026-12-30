// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GatewayI18nKey } from "./en.js";

export const fr: Record<GatewayI18nKey, string> = {
  "oauth.callback.headingSuccess": "Connexion reçue",
  "oauth.callback.headingCancelled": "Connexion annulée",
  "oauth.callback.headingError": "La connexion n’a pas abouti",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "Vous pouvez fermer cette page et revenir à Omnesis.",
  "oauth.callback.error.access_denied": "Rien n’a été connecté.",
  "oauth.callback.error.invalid_request":
    "Le fournisseur OAuth a rejeté la requête, jugée mal formée.",
  "oauth.callback.error.invalid_client": "Les identifiants du client OAuth sont mal configurés.",
  "oauth.callback.error.invalid_grant": "L’autorisation accordée a été rejetée.",
  "oauth.callback.error.unauthorized_client":
    "Le client OAuth n’est pas autorisé pour ce type d’autorisation.",
  "oauth.callback.error.unsupported_response_type":
    "Le fournisseur OAuth ne prend pas en charge le type de réponse demandé.",
  "oauth.callback.error.invalid_scope":
    "Les portées demandées ont été rejetées par le fournisseur OAuth.",
  "oauth.callback.error.server_error": "Le fournisseur OAuth a renvoyé une erreur interne.",
  "oauth.callback.error.temporarily_unavailable":
    "Le fournisseur OAuth est temporairement indisponible.",
  "oauth.callback.error.generic":
    "Le fournisseur OAuth a renvoyé une erreur. Réessayez depuis l’app Omnesis.",
  "oauth.callback.missingState":
    "Cette page a été ouverte sans connexion en cours. Lancez la connexion depuis Omnesis.",
  "oauth.callback.missingCode":
    "Le fournisseur vous a renvoyé sans terminer la connexion. Recommencez depuis Omnesis.",
  "oauth.callback.flowNotFound":
    "Cette connexion est terminée ou a expiré. Recommencez depuis Omnesis.",
  "oauth.callback.answeredOnCollector":
    "Cette connexion se termine sur la machine qui exécute le collector, pas ici.",
  "oauth.callback.alreadyUsed": "Cette connexion a déjà été reçue.",
  "oauth.callback.success": "Omnesis termine la connexion.",
  "oauth.callback.deliveryFailed":
    "Omnesis n’a pas pu transmettre cette connexion à l’ordinateur qui fait tourner la source. Réessayez depuis Omnesis.",
  "oauth.consent.eyebrow": "Demande d’accès à Omnesis",
  "oauth.consent.title": "Autoriser {clientName}",
  "oauth.consent.heading": "{clientName} veut se connecter",
  "oauth.consent.intro":
    "{clientNameBold} est un nom déclaré par le client. Vérifiez les destinations ci-dessous avant d’approuver. Cette page d’autorisation temporaire n’est pas appairée comme un appareil.",
  "oauth.consent.factResource": "Ressource MCP",
  "oauth.consent.factRedirects": "Redirige vers",
  "oauth.consent.scanPrompt": "Scannez avec Omnesis sur iPhone ou Android",
  "oauth.consent.qrAria": "Scanner pour autoriser dans l’app mobile Omnesis",
  "oauth.consent.qrFallback": "Ouvrez Omnesis et saisissez le code d’autorisation ci-dessous.",
  "oauth.consent.qrUnavailable": "QR code indisponible. Saisissez le code.",
  "oauth.consent.codePrompt":
    "Ou ouvrez un portail Omnesis ou une app mobile authentifiés et saisissez ce code :",
  "oauth.consent.copyCodeAria": "Copier le code d’autorisation",
  "oauth.consent.stepsHint":
    "Omnesis vous guide ensuite en trois étapes : choisir ce que ce client peut faire, choisir ses données et la confidentialité, puis vérifier et autoriser.",
  "oauth.consent.expiresStatus":
    "Cette demande expire à {expiresAt}. Vous pouvez l’approuver depuis {link}.",
  "oauth.consent.connectLinkText": "Portail Réglages → Accès → Connecter un agent",
  "oauth.consent.state.approved.title": "Approuvée",
  "oauth.consent.state.approved.detail": "{clientName} peut terminer la connexion.",
  "oauth.consent.state.denied.title": "Refusée",
  "oauth.consent.state.denied.detail": "Rien n’a été partagé.",
  "oauth.consent.state.expired.title": "Expirée",
  "oauth.consent.state.expired.detail": "Cette demande d’autorisation a expiré.",
  "oauth.consent.state.done.title": "Terminé",
  "oauth.consent.state.done.detail": "Vous pouvez fermer cette page.",
  "oauth.consent.gone.title": "Demande d’autorisation indisponible",
  "oauth.consent.gone.heading": "Cette demande n’est plus disponible",
  "oauth.consent.gone.p1":
    "Les demandes d’autorisation durent dix minutes et chacune n’est tranchée qu’une fois. Celle-ci a expiré ou a déjà été approuvée ou refusée : le lien et son code ne fonctionneront plus.",
  "oauth.consent.gone.p2":
    "Pour connecter ce client, relancez la connexion depuis le client — il affichera un nouveau code — puis approuvez-le depuis Omnesis sur votre téléphone ou depuis {link}.",
  "oauth.consent.finished.title": "Connexion terminée",
  "oauth.consent.finished.heading": "Le client a déjà terminé la connexion",
  "oauth.consent.finished.body": "Vous pouvez fermer cette fenêtre.",
  "startup.docTitle": "Démarrage · Omnesis",
  "startup.titleStarting": "Votre gateway démarre",
  "startup.subtitleStarting": "Votre page s’ouvrira automatiquement.",
  "startup.titleFailed": "Votre gateway n’a pas pu démarrer",
  "startup.subtitleFailed": "Consultez les journaux du service du gateway.",
  "startup.phaseFailed": "Le démarrage requiert votre attention",
  "startup.summaryFailed": "Cette page se reconnectera si le gateway redémarre.",
  "startup.titleStopping": "Votre gateway s’arrête",
  "startup.subtitleStopping": "Fermeture des services en toute sécurité.",
  "startup.phaseStopping": "Arrêt des services",
  "startup.summaryStopping": "En attente du retour du gateway.",
  "startup.phaseReady": "Prêt",
  "startup.summaryReady": "Ouverture de votre page…",
  "startup.cardAria": "Progression du démarrage du gateway",
  "startup.phaseInitial": "Progression du démarrage",
  "startup.stepsAria": "Étapes du démarrage",
  "startup.summaryConnecting": "Connexion à votre gateway…",
  "startup.noscript":
    "Activez JavaScript pour suivre le démarrage en direct, puis actualisez pour ouvrir votre page.",
  "startup.state.pending": "En attente",
  "startup.state.running": "En cours",
  "startup.state.succeeded": "Terminé",
  "startup.state.skipped": "Inutile",
  "startup.state.failed": "Échec",
  "startup.state.blocked": "Bloqué",
  "startup.state.upNext": "Ensuite",
  "startup.elapsed": "{duration} écoulées",
  "startup.stepsComplete": "{completed} étapes sur {total} terminées",
  "startup.stepsParallel": "{count} étapes s’exécutent en parallèle.",
  "startup.migrationsCommitted": "{completed} migrations sur {total} validées",
  "startup.applyingMigration": " · application de la migration {current}",
  "startup.reconnectingPhase": "Reconnexion à votre gateway",
  "startup.reconnectingWithSnapshot":
    "Affichage du dernier état de démarrage confirmé. En attente d’une mise à jour…",
  "startup.reconnectingWithoutSnapshot":
    "En attente de la progression du démarrage. Cette page se reconnectera automatiquement.",
  "push.deviceFallback": "Un appareil",
  "push.kind.ios": "Un appareil iOS",
  "push.kind.android": "Un appareil Android",
  "push.kind.collector": "Un collector",
  "push.kind.cli": "Un client en ligne de commande",
  "push.kind.portal": "Un navigateur",
  "push.pairing.joinedTitle": "Nouvel appareil connecté",
  "push.pairing.joinedBody":
    "{device} s’est connecté à votre gateway. Ce n’est pas vous ? Touchez pour le retirer.",
  "push.pairing.requestTitle": "Est-ce bien vous ?",
  "push.pairing.requestBody": "{device} veut se connecter à votre gateway. Touchez pour vérifier.",
  "push.certIncident.title": "Vérification de sécurité requise",
  "push.certIncident.body":
    "Omnesis a trouvé un certificat pour votre gateway qu’il n’a pas demandé. Les nouveaux appareils attendent désormais votre approbation. Sur le gateway, lancez omnesis cloud status pour les détails.",
  "push.needsAuth.title": "Reconnexion requise",
  "push.needsAuth.body":
    "Reconnectez-vous sur {deviceName} pour que {principal} continue de se synchroniser.",
  "push.sourcePerm.fallbackSource": "Source mobile",
  "push.sourcePerm.fallbackDevice": "l’appareil concerné",
  "push.sourcePerm.fallbackLabel": "Autorisation d’accès",
  "push.sourcePerm.fallbackImpact": "La collecte de données est dégradée.",
  "push.sourcePerm.fallbackRemediation": "Ouvrez Omnesis pour rétablir l’accès.",
  "push.sourcePerm.staleTitle": "Contrôle de source en retard",
  "push.sourcePerm.staleBody":
    "Aucun contrôle d’autorisation récent pour {sourceName} n’est arrivé d’un appareil contributeur. Ouvrez Omnesis sur {deviceName} ou un autre appareil contributeur pour vérifier l’accès en arrière-plan. Si un appareil ne contribue plus à cette source, retirez-le des appareils appairés.",
  "push.sourcePerm.title": "Autorisation de source à vérifier",
  "push.sourcePerm.body": "{sourceName} sur {deviceName} — {label} : {impact} {remediation}",
  "push.sourceStopped.title": "Une source ne répond plus",
  "push.sourceStopped.body":
    "Omnesis n’a pas pu vérifier entièrement {sources} sur {deviceName} depuis plus longtemps que d’habitude. Des données récentes peuvent manquer.",
  "push.sourceStopped.holdingBody":
    "Omnesis n’a pas pu vérifier entièrement {sources} sur {deviceName} depuis plus longtemps que d’habitude. En attente : {watches}.",
  "push.quietDevice.title": "Utilisez-vous encore {deviceName} ?",
  "push.quietDevice.body":
    "Il n’a rien envoyé depuis deux semaines et Omnesis l’attend toujours. Ouvrez-y Omnesis pour qu’il se mette à jour, ou cessez de l’attendre dans Sources.",
  "push.quietDevice.holdingBody":
    "Il n’a rien envoyé depuis deux semaines et Omnesis l’attend toujours. En attente : {watches}. Ouvrez-y Omnesis pour qu’il se mette à jour, ou cessez de l’attendre dans Sources.",
  "push.privacy.title": "Examen de confidentialité requis",
  "push.privacy.body": "Ouvrez Omnesis pour examiner une réponse.",
  "push.tailscale.waitingTitle": "Appareil en attente",
  "push.tailscale.waitingWhere": " sur {machine}",
  "push.tailscale.waitingBody":
    "{name}{where} veut se connecter via Tailscale. Touchez pour vérifier.",
  "push.tailscale.joinedTitle": "Nouvel appareil ajouté",
  "push.tailscale.joinedBody":
    "{name} a rejoint votre gateway via Tailscale. Ce n’est pas vous ? Retirez-le dans Appareils.",
};
