// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ExtensionCatalog } from "./en.js";

export const fr: ExtensionCatalog = {
  "safari.brandSub": "Capture Safari",
  "safari.thisSite": "Ce site",
  "safari.allSites": "Tous les sites",
  "safari.pauseHour": "Suspendre une heure",
  "safari.pauseOpen": "Suspendre jusqu’à la reprise",
  "safari.resume": "Reprendre la capture",
  "safari.checking": "Vérification…",
  "safari.unpairedHeadline": "Pas encore connecté",
  "safari.unpairedDetail":
    "Ouvrez l’app Omnesis et appairez-la avec votre gateway. Les pages lues dans Safari seront alors enregistrées dans votre index.",
  "safari.queuedWaiting": {
    one: "{count} page attend d’être envoyée.",
    other: "{count} pages attendent d’être envoyées.",
  },
  "safari.lastSavedAt": "Dernière page enregistrée à {time}.",
  "safari.waitingPolicyHeadline": "En attente de votre gateway",
  "safari.waitingPolicyDetail":
    "Rien n’est capturé tant que {gatewayHost} n’a pas envoyé ses réglages de capture.",
  "safari.pausedHeadline": "La capture est en pause",
  "safari.pausedUntil": "Reprise à {time}.",
  "safari.pausedIndefinite": "En pause jusqu’à votre reprise.",
  "safari.refusedHeadline": "Ouvrez l’app Omnesis",
  "safari.refusedDetail":
    "Votre gateway a refusé la connexion de Safari. Ouvrir l’app la rétablit ; les pages déjà lues sont conservées sur cet appareil.",
  "safari.unreachableHeadline": "Gateway injoignable",
  "safari.unreachableDetail":
    "Les pages sont conservées sur cet appareil et envoyées quand {gatewayHost} répondra.",
  "safari.siteExcludedHeadline": "Ce site n’est pas capturé",
  "safari.connectedTo": "Connecté à {gatewayHost}.",
  "safari.blockedHeadline": "Pas encore autorisé sur ce site",
  "safari.blockedDetail":
    "Autorisez Omnesis pour ce site dans le menu de page de Safari, puis rechargez la page. D’ici là, rien n’est lu ici.",
  "safari.pageExcludedHeadline": "Cette page n’est pas capturée",
  "safari.sensitiveFieldDetail":
    "Les pages avec un champ de mot de passe, de code ou de carte ne sont jamais lues.",
  "safari.capturingHeadline": "Les pages lues sont enregistrées",
  "safari.includeSite": "Capturer à nouveau ce site",
  "safari.excludeSite": "Ne pas capturer ce site",
  "safari.appNoAnswer": "L’app Omnesis n’a pas répondu.",
  "chrome.brandSub": "Capture du navigateur",
  "chrome.tellOmnesis": "Dire à Omnesis",
  "chrome.tellOmnesisShortcutMissing":
    "Dire à Omnesis · Attribuez un raccourci dans chrome://extensions/shortcuts",
  "chrome.tellOmnesisShortcut": "Dire à Omnesis · {shortcut}",
  "chrome.yes": "Oui",
  "chrome.no": "Non",
  "chrome.checking": "vérification…",
  "chrome.sourceFallback": "Source",
  "chrome.pageFallback": "Page",
  "chrome.noteFallback": "Note",
  "chrome.tryAgain": "Réessayer",
  "chrome.workerUnavailable": "service d’arrière-plan indisponible",
  "chrome.workerShortUnavailable": "service indisponible",
  "chrome.badge.notPaired": "Omnesis — non appairé",
  "chrome.badge.rejected":
    "Omnesis — pages rejetées par le gateway{reason}. Réappairez pour corriger.",
  "chrome.badge.badScope":
    "Omnesis — la portée d’appairage est obsolète ou inattendue ; réappairez pour n’utiliser que write:web",
  "chrome.badge.missingHost":
    "Omnesis — accès aux pages HTTPS manquant ; ouvrez les réglages d’appairage pour l’accorder",
  "chrome.badge.handoffDelayed":
    "Omnesis — transmission de la capture retardée ; nouvel essai tant que la page reste ouverte",
  "chrome.badge.serverPaused": "Omnesis — la collecte de ce navigateur est suspendue dans Omnesis",
  "chrome.badge.serverRemoved":
    "Omnesis — la source Navigateur a été retirée dans Omnesis ; réappairez pour reprendre",
  "chrome.badge.retry": "Omnesis — envoi conservé pour un nouvel essai : {reason}",
  "chrome.badge.paused": "Omnesis — capture suspendue",
  "chrome.badge.unreachable": "Omnesis — gateway injoignable{queued}",
  "chrome.badge.unreachableQueued": " ; {count} en file",
  "chrome.badge.degraded": "Omnesis — contrôle du gateway non concluant{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — en attente des réglages de capture du gateway ; rien n’est encore capturé",
  "chrome.badge.queueCorruption":
    "Omnesis — des envois en attente endommagés ont été supprimés ; la capture continue",
  "chrome.badge.queueOverflow":
    "Omnesis — quota d’envoi local atteint ; d’anciennes données en attente ont été supprimées",
  "chrome.badge.failure": "Omnesis — un envoi a été abandonné : {reason}",
  "chrome.badge.queued": {
    one: "Omnesis — {count} envoi en file",
    other: "Omnesis — {count} envois en file",
  },
  "chrome.badge.ready": "Omnesis — prêt à capturer",
  "chrome.warn.gatewayVersion":
    "Ce gateway ({gatewayVersion}) est en retard sur les exigences de capture de cette extension ({floor}). Mettez à jour le gateway.",
  "chrome.warn.rejected":
    "Le gateway rejette des pages : {reason}. Réappairez ce navigateur pour renouveler son token.",
  "chrome.warn.missingWriteScope": "le token n’a pas la portée d’écriture requise",
  "chrome.warn.badScope":
    "L’appairage de ce navigateur a une portée obsolète ou inattendue au lieu de write:web seul. Réappairez pour corriger.",
  "chrome.warn.missingHost":
    "Chrome n’autorise pas Omnesis à observer les pages HTTPS. Ouvrez les réglages d’appairage et accordez l’accès aux pages HTTPS.",
  "chrome.warn.handoffDelayed":
    "La transmission de la capture est retardée. Omnesis réessaie ; gardez la page ouverte.",
  "chrome.warn.serverPaused":
    "La collecte de ce navigateur est suspendue dans Omnesis. Reprenez-y la source Navigateur pour continuer.",
  "chrome.warn.serverRemoved":
    "Omnesis a cessé de collecter depuis ce navigateur — la source Navigateur a été retirée. Réappairez ce navigateur pour reprendre.",
  "chrome.warn.retryDoc":
    "Échec de l’envoi de la page : {reason}. L’envoi est conservé et sera retenté automatiquement.",
  "chrome.warn.retryVisit":
    "Échec de l’envoi des statistiques de visite : {reason}. L’envoi est conservé et sera retenté automatiquement.",
  "chrome.warn.unreachable":
    "Gateway injoignable pour le moment — les captures sont mises en file et seront synchronisées à son retour.",
  "chrome.warn.degraded":
    "Le gateway a répondu, mais son contrôle de santé est non concluant{reason}. Omnesis revérifiera automatiquement.",
  "chrome.warn.waitingPolicy":
    "Les réglages de capture n’ont pas encore été chargés depuis le gateway. Rien n’est capturé d’ici là ; Omnesis réessaie.",
  "chrome.warn.queueCorruptionUnknown":
    "Les envois en attente étaient endommagés et ont dû être réinitialisés. Les nouvelles pages continuent d’être synchronisées.",
  "chrome.warn.queueCorruptionCount": {
    one: "{count} envoi en attente endommagé a été supprimé. Les nouvelles pages continuent d’être synchronisées.",
    other:
      "{count} envois en attente endommagés ont été supprimés. Les nouvelles pages continuent d’être synchronisées.",
  },
  "chrome.warn.queueOverflow":
    "Quota d’envoi local atteint. Abandonnés : {docs} et {visits} ; la capture continue.",
  "chrome.warn.queueOverflowDocs": {
    one: "{count} envoi de page",
    other: "{count} envois de pages",
  },
  "chrome.warn.queueOverflowVisits": {
    one: "{count} envoi de statistiques de visite",
    other: "{count} envois de statistiques de visite",
  },
  "chrome.warn.failureDoc": {
    one: "{count} envoi de page a été abandonné : {reason}.",
    other: "{count} envois de pages ont été abandonnés : {reason}.",
  },
  "chrome.warn.failureVisit": {
    one: "{count} envoi de statistiques de visite a été abandonné : {reason}.",
    other: "{count} envois de statistiques de visite ont été abandonnés : {reason}.",
  },
  "chrome.page.excl.excluded-domain": "Exclu — ce site figure sur votre liste",
  "chrome.page.excl.owned-domain": "Couvert par une autre source",
  "chrome.page.excl.built-in-domain": "Site de courriel, messagerie ou mots de passe",
  "chrome.page.excl.skipped-path": "Page de connexion, paiement ou identifiants",
  "chrome.page.excl.sensitive-field": "Champ de mot de passe, code ou carte sur la page",
  "chrome.page.excl.gateway-host": "Il s’agit de votre gateway Omnesis",
  "chrome.page.excl.removed-page": "Supprimée de votre index",
  "chrome.page.excl.invalid-url": "Non éligible",
  "chrome.page.excl.paused": "Capture suspendue",
  "chrome.page.excl.no-policy": "En attente des réglages de capture",
  "chrome.page.excl.unpaired": "Non appairé",
  "chrome.page.excl.fallback": "Exclue par les réglages de capture",
  "chrome.page.accessMissing": "Accès non accordé",
  "chrome.page.checkFailed": "Échec du contrôle",
  "chrome.page.unavailable": "Indisponible",
  "chrome.page.ineligible": "Non éligible",
  "chrome.page.watching": "Suivie (après 5 s)",
  "chrome.page.checking": "Vérification de l’éligibilité",
  "chrome.page.handoffDelayed": "Transmission retardée — nouvel essai",
  "chrome.page.notAttached": "Non suivie — rechargez la page",
  "chrome.page.notAttachedWarn":
    "Omnesis ne suit pas cette page déjà ouverte. Rechargez-la pour activer la capture.",
  "chrome.popup.connectIntro":
    "Enregistrez les pages lues dans votre index privé. Connectez-vous avec un code d’appairage ou votre compte Omnesis.",
  "chrome.popup.ackWarning": "Fermer l’avis de perte passée",
  "chrome.popup.connectBrowser": "Connecter le navigateur",
  "chrome.popup.settings": "Réglages",
  "chrome.popup.reviewConnection": "Vérifier la connexion",
  "chrome.popup.labelGateway": "Gateway",
  "chrome.popup.labelPending": "Envois en attente",
  "chrome.popup.labelCurrentPage": "Page actuelle",
  "chrome.popup.labelLastSync": "Dernière page envoyée",
  "chrome.popup.connectionDetails": "Détails de connexion",
  "chrome.popup.labelChecked": "Gateway vérifié",
  "chrome.popup.labelPaired": "Appairé",
  "chrome.popup.labelScope": "Peut indexer les pages",
  "chrome.popup.excludeHint":
    "Les domaines exclus et les pauses s’appliquent à tous les navigateurs appairés à ce gateway.",
  "chrome.popup.screenshotsLabel": "Capture d’écran de chaque page",
  "chrome.popup.screenshotsHint":
    "La partie visible de la page, réglage partagé par tous les navigateurs appairés. Les captures ne sont pas caviardées comme le texte ; chacune est supprimée avec sa page.",
  "chrome.popup.screenshotsNotAllowed":
    "Chrome n’a pas encore autorisé ce navigateur à faire des captures d’écran.",
  "chrome.popup.allowScreenshots": "Autoriser les captures",
  "chrome.popup.recentSummary": "Pages synchronisées récemment",
  "chrome.popup.justNow": "à l’instant",
  "chrome.popup.minutesAgo": "il y a {count} min",
  "chrome.popup.hoursAgo": "il y a {count} h",
  "chrome.popup.daysAgo": "il y a {count} j",
  "chrome.popup.resumesInMin": "reprise dans {min} min",
  "chrome.popup.resumesInHr": "reprise dans {hr} h{minPart}",
  "chrome.popup.controlFailedWarn":
    "La commande de capture n’a pas atteint le service d’arrière-plan de l’extension. Rechargez l’extension et réessayez.",
  "chrome.popup.stateControlFailed": "Commande en échec",
  "chrome.popup.checkFailedWarn":
    "Le contrôle d’arrière-plan de l’extension a échoué. Rechargez-la depuis chrome://extensions.",
  "chrome.popup.stateCheckFailed": "Échec du contrôle",
  "chrome.popup.pausedAll": "Capture suspendue dans tous les navigateurs appairés",
  "chrome.popup.pausedAllUntil":
    "Capture suspendue dans tous les navigateurs appairés — {resumesIn}",
  "chrome.popup.resumeCapturing": "Reprendre la capture",
  "chrome.popup.pauseAllLabel": "Suspendre la capture dans tous les navigateurs appairés",
  "chrome.popup.pause1h": "1 heure",
  "chrome.popup.pause1d": "1 jour",
  "chrome.popup.pauseIndef": "Jusqu’à la reprise",
  "chrome.popup.stateNotCapturing": "Aucune capture",
  "chrome.popup.hostExcluded": "{host} est exclu.",
  "chrome.popup.excludeHost": "Exclure {host}",
  "chrome.popup.excludeFailed": "Impossible d’exclure {host} : {error}",
  "chrome.popup.viaRelay": "via le relais Omnesis",
  "chrome.popup.stateUnpaired": "Non appairé",
  "chrome.popup.statePaused": "En pause",
  "chrome.popup.stateNotSyncing": "Pas de synchro",
  "chrome.popup.stateSyncing": "Synchronisation",
  "chrome.popup.stateReady": "Prêt",
  "chrome.options.docTitle": "Omnesis — Réglages du navigateur",
  "chrome.options.titlePaired": "Réglages du navigateur",
  "chrome.options.titleSetup": "Configurer la capture",
  "chrome.options.titleConnect": "Se connecter à Omnesis",
  "chrome.options.descPaired": "Gérez la connexion et les réglages de capture de ce navigateur.",
  "chrome.options.descSetup":
    "Choisissez un nom de profil et confirmez ce que ce navigateur peut capturer.",
  "chrome.options.descConnect":
    "Créez un code d’appairage pour extension de navigateur dans Réglages → Appareils sur votre gateway.",
  "chrome.options.tailscaleTitle": "Vous utilisez Tailscale ?",
  "chrome.options.tailscaleP1":
    "Cela ressemble à une adresse Tailscale. Pour un gateway privé, installez ou ouvrez Tailscale sur cet ordinateur et connectez-vous au même réseau Tailscale que votre gateway. Puis réessayez avec le même code d’appairage.",
  "chrome.options.tailscaleInstall": "Installer Tailscale",
  "chrome.options.tailscaleP2":
    "Si cela échoue encore, vérifiez que le gateway est en ligne et que Chrome fait confiance à son certificat HTTPS.",
  "chrome.options.connectedToPrefix": "Connecté à ",
  "chrome.options.captureOnly": "Capture du navigateur uniquement",
  "chrome.options.captureScopePrefix": "Portée de la capture : ",
  "chrome.options.chromeNotWatching": "Chrome n’autorise pas Omnesis à observer les pages HTTPS.",
  "chrome.options.grantHttps": "Autoriser l’accès aux pages HTTPS",
  "chrome.options.unpair": "Désappairer",
  "chrome.options.connectManualAria": "Se connecter avec un code d’appairage",
  "chrome.options.wherePairingCode": "Où obtenir un code d’appairage",
  "chrome.options.wherePairingCodePrefix":
    "Créez-en un dans le portail de votre gateway ou lancez ",
  "chrome.options.gatewayUrlLabel": "URL du gateway",
  "chrome.options.gatewayUrlHint":
    "Utilisez un nom d’hôte HTTPS approuvé par le navigateur. Les adresses IP et les certificats non approuvés ne sont pas pris en charge.",
  "chrome.options.pairingCodeLabel": "Code d’appairage",
  "chrome.options.pairingCodePlaceholder": "Code à 10 caractères",
  "chrome.options.continue": "Continuer",
  "chrome.options.connectAccountAria": "Se connecter avec un compte Omnesis",
  "chrome.options.haveAccount": "Vous avez un compte Omnesis ?",
  "chrome.options.accountHint":
    "Les comptes sont sur invitation. Connectez-vous avec Google ou une passkey.",
  "chrome.options.signIn": "Se connecter à Omnesis",
  "chrome.options.chooseGateway": "Choisissez votre gateway",
  "chrome.options.verifyDevicePrompt":
    "Ouvrez Omnesis sur un appareil que vous utilisez déjà et n’approuvez ce navigateur que si son code correspond :",
  "chrome.options.waitingApproval": "En attente de votre approbation…",
  "chrome.options.codesMatch": "Les codes correspondent — continuer",
  "chrome.options.cancelSignIn": "Annuler la connexion",
  "chrome.options.keepTabOpen": "Gardez cet onglet ouvert jusqu’à la fin.",
  "chrome.options.profileNameTitle": "Nom de ce profil Chrome",
  "chrome.options.profileLabelInput": "Nom du profil",
  "chrome.options.profilePlaceholder": "Chrome du travail",
  "chrome.options.profileHint":
    "Affiché à côté des pages capturées depuis ce profil Chrome. Exemple : Chrome du travail, Chrome perso.",
  "chrome.options.profileMissing":
    "Ajoutez un nom pour qu’Omnesis sache quel profil Chrome a capturé chaque page.",
  "chrome.options.saveProfileName": "Enregistrer le nom",
  "chrome.options.disclosureTitle": "Capture du navigateur",
  "chrome.options.disclosureP1":
    "Omnesis capture le contenu lisible, l’URL et le titre des pages HTTPS que vous lisez, ainsi que les heures de visite, le temps de lecture actif et le nom de ce profil Chrome. Cela peut inclure des pages où vous êtes connecté. Les captures ne vont qu’au gateway que vous choisissez.",
  "chrome.options.disclosureP2":
    "Les captures d’écran sont désactivées sauf si vous les activez dans les réglages. Activées, elles enregistrent la partie visible de chaque page capturée, sans caviardage.",
  "chrome.options.disclosureP3Prefix":
    "Les fenêtres de navigation privée, les pages de connexion et les sites exclus ne sont jamais capturés. Vous pouvez à tout moment suspendre la capture, exclure des sites ou désappairer.",
  "chrome.options.privacyPolicy": "Politique de confidentialité",
  "chrome.options.storageSummary": "Stockage et confidentialité",
  "chrome.options.storageBody":
    "La capture commence quand une page reste au premier plan au moins cinq secondes. Les captures attendent dans une file locale limitée. L’identifiant de connexion au gateway, l’ID stable de l’appareil, la file et l’état récent des envois sont stockés localement dans ce profil Chrome. Les réglages de capture, captures d’écran comprises, sont stockés sur votre gateway et partagés par ses navigateurs appairés.",
  "chrome.options.captureConsent": "J’ai compris et je veux démarrer la capture.",
  "chrome.options.startCapturing": "Démarrer la capture",
  "chrome.options.back": "Retour",
  "chrome.options.unpairedAccessWarn":
    "L’accès aux pages Chrome est toujours accordé, mais la capture est inactive sans appairage.",
  "chrome.options.removeHttpsAccess": "Retirer l’accès aux pages HTTPS",
  "chrome.options.excludedSitesTitle": "Sites exclus",
  "chrome.options.excludedSitesDesc":
    "Ces sites ne sont jamais capturés. Les sous-domaines sont inclus et les exclusions s’appliquent à tous les navigateurs connectés à ce gateway.",
  "chrome.options.addDomainLabel": "Ajouter un domaine",
  "chrome.options.exclusionPurge": "Supprimer aussi les pages déjà capturées sur ce domaine",
  "chrome.options.excludeDomainBtn": "Exclure le domaine",
  "chrome.options.exclusionsEmpty": "Aucun domaine exclu.",
  "chrome.options.exclusionsUnpaired":
    "Appairez ce navigateur pour gérer les exclusions partagées par vos navigateurs appairés.",
  "chrome.options.exclusionsLoading":
    "Les réglages de capture n’ont pas encore été chargés depuis le gateway.",
  "chrome.options.screenshotsTitle": "Captures d’écran des pages",
  "chrome.options.screenshotsDesc":
    "Quand ce réglage est activé, chaque navigateur appairé à votre gateway enregistre aussi une capture d’écran de la partie visible de chaque page capturée, et Omnesis l’affiche comme aperçu. Les captures d’écran ne sont pas caviardées comme le texte : tout ce que la page affiche figure dans l’image. Une capture est supprimée avec sa page. Désactivé tant que vous ne l’activez pas. Chrome n’autorise les captures d’écran qu’avec l’accès à tous les sites : l’activer le demande à Chrome dans ce navigateur ; chaque autre navigateur appairé le demande une fois, ici.",
  "chrome.options.allowScreenshotsBrowser": "Autoriser les captures dans ce navigateur",
  "chrome.options.setupGateway": "Gateway : {url}",
  "chrome.options.accountConsentError":
    "Lisez la note sur la capture et confirmez que vous voulez la démarrer.",
  "chrome.options.signInFailed": "Échec de la connexion : {error}",
  "chrome.options.connectingGateway": "Connexion à {name}…",
  "chrome.options.approveBrowserInfo":
    "Approuvez ce navigateur sur un appareil que vous utilisez déjà.",
  "chrome.options.approvedConfirmCode":
    "Approuvé. Confirmez qu’il s’agit bien du code comparé sur votre autre appareil.",
  "chrome.options.confirmCodesMatched":
    "Confirmez que les codes correspondaient pour terminer la connexion.",
  "chrome.options.signInWindowInfo":
    "Connectez-vous avec Google ou une passkey dans la fenêtre Omnesis.",
  "chrome.options.noGatewaysError":
    "Ce compte n’a aucun gateway. Connectez votre gateway à ce compte Omnesis, puis réessayez.",
  "chrome.options.gatewayOnline": "En ligne",
  "chrome.options.gatewayOffline": "Hors ligne",
  "chrome.options.chooseGatewayInfo": "Choisissez le gateway auquel connecter ce navigateur.",
  "chrome.options.chooseCaptureSettings": "Choisissez vos réglages de capture pour terminer.",
  "chrome.options.couldNotContinue": "Impossible de continuer : {error}",
  "chrome.options.enterPairingCode": "Saisissez le code d’appairage de votre gateway.",
  "chrome.options.enterProfileName": "Saisissez le nom de ce profil Chrome.",
  "chrome.options.profileNameTooLong": "Le nom du profil Chrome est trop long.",
  "chrome.options.startingCapture": "Démarrage de la capture…",
  "chrome.options.pairedGrantBelow": "{warning}. Accordez l’accès aux pages HTTPS ci-dessous.",
  "chrome.options.pairedDone": "Appairé. Vous pouvez fermer cette page.",
  "chrome.pairing.wrongKind":
    "Ce code est destiné à un autre type d’appareil. Dans Omnesis, ouvrez Sources, ajoutez Pages web pour obtenir un code pour ce navigateur, puis saisissez-le ici.",
  "chrome.options.couldNotStartCapture": "Impossible de démarrer la capture : {error}",
  "chrome.options.setupCancelled":
    "Configuration annulée. Choisissez à nouveau comment vous connecter.",
  "chrome.options.couldNotLoadConnection":
    "Impossible de charger les réglages de connexion : {error}",
  "chrome.options.profileSaved": "Nom du profil Chrome enregistré.",
  "chrome.options.couldNotSaveProfile": "Impossible d’enregistrer le nom du profil : {error}",
  "chrome.options.unpairPermWarn":
    "Désappairé, mais Chrome n’a pas pu retirer l’accès aux pages : {warning}. Retirez-le dans les réglages d’accès aux sites de l’extension.",
  "chrome.options.unpairedOk":
    "Désappairé. L’extension n’enverra plus rien avant un nouvel appairage.",
  "chrome.options.unpairFailed": "Échec du désappairage : {error}",
  "chrome.options.revokePermWarn":
    "Chrome n’a pas pu retirer l’accès aux pages : {warning}. Retirez-le dans les réglages d’accès aux sites de l’extension.",
  "chrome.options.httpsRemoved": "Accès aux pages HTTPS retiré.",
  "chrome.options.couldNotRemoveAccess": "Impossible de retirer l’accès aux pages : {error}",
  "chrome.options.httpsGranted":
    "Accès aux pages HTTPS accordé. Rechargez les pages déjà ouvertes pour les suivre.",
  "chrome.options.couldNotGrantAccess": "Impossible d’accorder l’accès aux pages : {error}",
  "chrome.options.removeBtn": "Retirer",
  "chrome.options.couldNotUpdateExclusions": "Impossible de mettre à jour les exclusions : {error}",
  "chrome.options.domainNoLongerExcluded":
    "{domain} n’est plus exclu dans aucun navigateur appairé.",
  "chrome.options.invalidDomain": "« {value} » n’est pas un domaine valide.",
  "chrome.options.domainExcludedPurged": {
    one: "{domain} est exclu dans tous les navigateurs appairés ; {count} page capturée supprimée.",
    other:
      "{domain} est exclu dans tous les navigateurs appairés ; {count} pages capturées supprimées.",
  },
  "chrome.options.domainExcluded": "{domain} est exclu dans tous les navigateurs appairés.",
  "chrome.options.signInCancelled":
    "Connexion annulée. Fermez la fenêtre de connexion si elle est encore ouverte.",
  "chrome.options.couldNotLoadSettings":
    "Impossible de charger les réglages de l’extension : {error}. Rechargez l’extension et cette page, puis réessayez.",
  "chrome.actions.couldNotSavePairing": "l’extension n’a pas pu enregistrer l’appairage",
  "chrome.actions.couldNotSaveProfile": "l’extension n’a pas pu enregistrer le nom du profil",
  "chrome.actions.couldNotActivateCapture": "l’extension n’a pas pu activer la capture des pages",
  "chrome.screenshots.hintUnpaired":
    "Appairez ce navigateur pour modifier ce réglage pour vos navigateurs appairés.",
  "chrome.screenshots.hintUnsupported":
    "Votre gateway doit être mis à jour avant d’activer les captures d’écran.",
  "chrome.screenshots.hintUnavailable":
    "Votre gateway ne peut pas stocker de captures pour le moment : aucune n’est prise.",
  "chrome.screenshots.hintNeedPermission":
    "Les captures sont activées pour vos navigateurs appairés, mais Chrome n’a pas autorisé celui-ci à les prendre.",
  "chrome.screenshots.hintDefault":
    "Ce réglage est partagé par tous les navigateurs appairés à ce gateway. Chrome demande à chacun l’autorisation de faire des captures d’écran.",
  "chrome.screenshots.allowOk": "Ce navigateur prend désormais des captures d’écran.",
  "chrome.screenshots.allowDenied":
    "Chrome n’a pas autorisé les captures d’écran dans ce navigateur.",
  "chrome.screenshots.toggleDenied":
    "Chrome n’a pas autorisé les captures d’écran dans ce navigateur : elles n’ont pas été activées.",
  "chrome.screenshots.couldNotChange": "Impossible de modifier les captures d’écran : {error}",
  "chrome.screenshots.enabledOk":
    "Chaque navigateur appairé enregistre désormais une capture d’écran de chaque page capturée.",
  "chrome.screenshots.disabledOk":
    "Les navigateurs appairés n’enregistrent plus de captures. Les captures existantes restent avec leurs pages.",
  "chrome.find.brandSub": "Index personnel",
  "chrome.find.inputAria": "Trouver dans Omnesis",
  "chrome.find.inputPlaceholder": "Que cherchez-vous ?",
  "chrome.find.searchAria": "Rechercher",
  "chrome.find.agentSearchAria": "Rechercher en mode agent",
  "chrome.find.opening": "Ouverture de la recherche…",
  "chrome.find.openSettings": "Ouvrir les réglages",
  "chrome.find.agentAuto": "Mode agent activé automatiquement",
  "chrome.find.agentRequested": "Mode agent activé",
  "chrome.find.resultsAria": "Résultats de recherche",
  "chrome.find.footerHint":
    "↑ ↓ pour choisir · Entrée pour ouvrir · Ctrl / ⌘ + Entrée pour une nouvelle copie.",
  "chrome.find.couldNotOpenResult": "Impossible d’ouvrir ce résultat",
  "chrome.find.unavailableGateway": "La recherche n’est pas disponible sur ce gateway.",
  "chrome.find.unavailable":
    "Recherche indisponible. Vérifiez la connexion au gateway et le mode expérimental.",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Recherche dans votre Omnesis…",
  "chrome.find.interrupted":
    "Recherche interrompue. Les résultats sont conservés ; relancez-la pour continuer.",
  "chrome.find.emptyPrompt": "Retrouvez quelque chose dont vous vous souvenez.",
  "chrome.find.notSavedPressEnter":
    "Cette recherche n’est plus enregistrée dans le navigateur. Appuyez sur Entrée pour la relancer.",
  "chrome.find.pressEnter": "Appuyez sur Entrée pour rechercher.",
  "chrome.find.noResults": "Aucun lien trouvé. Essayez une autre requête.",
  "chrome.find.resultsSummary": {
    one: "{count} résultat · ↑ ↓ pour choisir · Entrée pour ouvrir",
    other: "{count} résultats · ↑ ↓ pour choisir · Entrée pour ouvrir",
  },
  "chrome.find.openTabBadge": "Onglet ouvert",
  "chrome.find.fromEvidence": "D’après {titles}",
  "chrome.find.gatewayUnavailable": "Gateway indisponible",
  "chrome.find.searchFailed": "Échec de la recherche",
  "chrome.find.searchFailedRetry": "Échec de la recherche. Réessayez.",
  "chrome.notes.opening": "Ouverture de votre note…",
  "chrome.notes.newNoteBtn": "Nouvelle note",
  "chrome.notes.editSavedLabel": "Modifier la note enregistrée",
  "chrome.notes.originalAttachedHint":
    "La page d’origine et le passage sélectionné restent joints.",
  "chrome.notes.saveChanges": "Enregistrer",
  "chrome.notes.discardChanges": "Abandonner",
  "chrome.notes.editsKeptHint":
    "Ctrl / ⌘ + Entrée pour enregistrer. Les modifications sont conservées dans ce navigateur.",
  "chrome.notes.selectedPassage": "Passage sélectionné",
  "chrome.notes.yourNote": "Votre note",
  "chrome.notes.notePlaceholder": "Que souhaitez-vous retenir ?",
  "chrome.notes.saveToOmnesis": "Enregistrer dans Omnesis",
  "chrome.notes.discardDraft": "Abandonner le brouillon",
  "chrome.notes.draftsKeptHint":
    "Ctrl / ⌘ + Entrée pour enregistrer. Les brouillons sont conservés dans ce navigateur.",
  "chrome.notes.unsupported":
    "Dire à Omnesis n’est pas disponible sur ce gateway. Votre brouillon est conservé.",
  "chrome.notes.disabled":
    "Dire à Omnesis est indisponible. Vérifiez la connexion au gateway et le mode expérimental. Votre brouillon est conservé.",
  "chrome.notes.pendingSync": {
    one: "{count} note attend d’être synchronisée. Elle est conservée dans ce navigateur.",
    other:
      "{count} notes attendent d’être synchronisées. Elles sont conservées dans ce navigateur.",
  },
  "chrome.notes.saved": "Enregistré dans Omnesis.",
  "chrome.notes.writePrompt": "Écrivez une note sur cette page.",
  "chrome.notes.editUnsent": "Modifier la note non envoyée : {title}",
  "chrome.notes.reopenFailed": "Impossible de rouvrir votre note non envoyée.",
  "chrome.notes.extensionUnavailable":
    "L’extension est indisponible. Rouvrez ce panneau pour continuer.",
  "chrome.notes.charsOver":
    "{count} caractères au-delà de la limite. Raccourcissez la note ou la citation.",
  "chrome.notes.charsLeft": "{count} caractères restants, page et citation comprises",
  "chrome.notes.draftNotSaved":
    "Impossible d’enregistrer le brouillon. Gardez ce panneau ouvert et réessayez.",
  "chrome.notes.draftDiscarded":
    "Brouillon abandonné. Utilisez le raccourci, le menu de page ou la fenêtre de l’extension pour créer une note.",
  "chrome.notes.draftNotDiscarded": "Votre brouillon n’a pas été abandonné.",
  "chrome.notes.notSavedDraftKept":
    "Votre note n’a pas été enregistrée. Le brouillon est conservé.",
  "chrome.notes.notSentDraftKept": "Votre note n’a pas été envoyée. Le brouillon est conservé.",
  "chrome.notes.savedOnPage": "Notes enregistrées sur cette page",
  "chrome.notes.editKeptRetry": "Votre modification est conservée. Réessayez.",
  "chrome.notes.savedUnavailable":
    "Les notes enregistrées sont indisponibles. Votre modification est conservée.",
  "chrome.notes.editBrowserSaveFailed":
    "Impossible d’enregistrer la modification dans ce navigateur. Gardez ce panneau ouvert et réessayez.",
  "chrome.notes.changesSaved": "Modifications enregistrées dans Omnesis.",
  "chrome.notes.editNotSent": "Votre modification n’a pas été envoyée. Réessayez.",
  "chrome.notes.newNoteConnectFailed":
    "Impossible d’ouvrir une nouvelle note. Vérifiez la connexion au gateway et réessayez.",
  "chrome.notes.newNoteFailed": "Impossible d’ouvrir une nouvelle note. Réessayez.",
  "chrome.notes.unpairCheckError":
    "Impossible de vérifier les notes non envoyées. Réessayez de désappairer.",
  "chrome.notes.unpairConfirm":
    "Désappairer supprime les brouillons, modifications non enregistrées et notes non envoyées de ce navigateur. Les notes enregistrées restent dans Omnesis. Désappairer ?",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "Fin de la connexion…",
  "chrome.signIn.finishingDetail": "Omnesis connecte votre compte.",
  "chrome.signIn.slow": "Revenez à Omnesis",
  "chrome.signIn.slowDetail":
    "La connexion a été transmise. L’onglet Omnesis en montre le résultat.",
  "chrome.signIn.done": "Connexion réussie",
  "chrome.signIn.closeTab": "Vous pouvez fermer cet onglet.",
  "chrome.signIn.refused": "Connexion refusée",
  "chrome.signIn.failed": "La connexion n’a pas abouti",
  "chrome.signIn.retryDetail":
    "Revenez à l’onglet Omnesis pour réessayer. Vous pouvez fermer cet onglet.",
  "chrome.signIn.over": "Cette connexion est terminée",
};
