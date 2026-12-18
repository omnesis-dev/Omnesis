// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Italian catalog for the guided access level flow: the steps that choose an
// access level's permissions, data and privacy, and the review of its changes.

export const accessFlow = {
  // Actions shared by the flow's pages
  "access.flow.action.back": "Indietro",
  "access.flow.action.change": "Modifica",
  "access.flow.action.continue": "Continua",
  "access.flow.action.done": "Fatto",
  "access.flow.action.reviewChanges": "Rivedi le modifiche",

  // views/access/level-flow.js
  "access.flow.page.name": "Come vuoi chiamare questo livello di accesso?",
  "access.flow.page.review": "Vuoi creare questo livello di accesso?",
  "access.flow.page.overview": "Cosa vuoi modificare?",
  "access.flow.page.changes": "Rivedi le modifiche",
  "access.flow.progress.label": "Avanzamento",
  "access.flow.progress.finalReview": "Revisione finale",
  "access.flow.progress.updateDecision": "Aggiorna la tua scelta",
  "access.flow.progress.create": "Crea un livello di accesso",
  "access.flow.progress.edit": "Modifica il livello di accesso",
  "access.flow.progress.editDecision": "Modifica la scelta",

  // views/access/level-flow-state.js
  "access.flow.boundary.notShared": "Non condiviso",
  "access.flow.boundary.allContent": "Tutti i contenuti",
  "access.flow.boundary.filtered": {
    one: "{mode} · {count} elemento",
    other: "{mode} · {count} elementi",
  },

  // views/access/level-decisions.js
  "access.flow.question.answerData": "Quali sorgenti può usare Answer?",
  "access.flow.question.directData": "Quali sorgenti può leggere Direct?",
  "access.flow.question.directDetail":
    "Direct consente all’agente di leggere direttamente i record originali consentiti, senza la revisione della privacy di Answer.",
  "access.flow.question.future": "E le nuove sorgenti?",
  "access.flow.question.release": "Come devono essere rilasciate le risposte?",
  "access.flow.question.watches": "Gli agenti possono mantenere watch?",
  "access.flow.direct.sameAsAnswer": "Usa le stesse sorgenti e gli stessi filtri di Answer",
  "access.flow.direct.ownSources": "Scegli sorgenti diverse",
  "access.flow.info.about": "Informazioni: {topic}",
  "access.flow.release.reviewed": "Esamina le risposte con una policy sulla privacy",
  "access.flow.release.reviewedTopic": "revisione della privacy",
  "access.flow.release.reviewedInfo":
    "La policy sulla privacy selezionata esamina ogni risposta prima che venga rilasciata.",
  "access.flow.release.policyAria": "Policy sulla privacy per Answer",
  "access.flow.release.unreviewed": "Rilascia senza revisione della privacy",
  "access.flow.release.unreviewedTopic": "rilascio automatico",
  "access.flow.release.unreviewedInfo":
    "L’agente vede solo i dati dei record consentiti, ma nessun revisore della privacy controlla la risposta.",
  "access.flow.watches.off": "Nessun watch",
  "access.flow.watches.policy": "Segui la policy sulla privacy",
  "access.flow.watches.ask": "Chiedimi per ogni watch",
  "access.flow.watches.needsEverySource":
    "Gli agenti scoprono cosa ha rilevato un watch solo chiedendolo ad Answer, quindi i watch richiedono che Answer usi tutte le sorgenti, comprese le nuove.",
  "access.flow.watches.needsUnfiltered":
    "Gli agenti scoprono cosa ha rilevato un watch solo chiedendolo ad Answer, quindi i watch richiedono che Answer usi tutte le sorgenti, comprese le nuove, senza filtri.",
  "access.flow.watches.changeAnswer": "Modifica le sorgenti di Answer",
  "access.flow.watches.none": "Nessun watch",
  "access.flow.future.answerAndDirect": "Answer e Direct",
  "access.flow.future.keepBlocked": "Mantieni bloccate le nuove sorgenti",
  "access.flow.future.keepBlockedDetail": "Consentirò ogni nuova sorgente quando lo deciderò.",
  "access.flow.future.allow": "Consenti automaticamente le nuove sorgenti",
  "access.flow.future.allowDetail": "Le nuove sorgenti verranno incluse senza un’altra approvazione.",

  // views/access/level-data-decision.js
  "access.flow.data.selectionAria": "Selezione delle sorgenti per {capability}",
  "access.flow.data.find": "Trova una sorgente",
  "access.flow.data.allowedCount": "{allowed} di {total} consentite",
  "access.flow.data.shareAccountAria": "Condividi {source} {account}",
  "access.flow.data.shareSourceAria": "Condividi l’account {source}",
  "access.flow.data.view": "Visualizza",
  "access.flow.data.changeContentAria": "Modifica i contenuti di {source}",
  "access.flow.data.viewContentAria": "Visualizza i contenuti di {source}",
  "access.flow.data.noAccounts":
    "Nessun account connesso disponibile. Connetti una sorgente prima di concedere l’accesso ai dati.",
  "access.flow.data.noMatch": "Nessun account corrisponde a questa ricerca.",

  // views/access/level-review.js
  "access.flow.decision.name": "Nome",
  "access.flow.decision.permissions": "Permessi",
  "access.flow.decision.answerData": "Dati di Answer",
  "access.flow.decision.directData": "Dati di Direct",
  "access.flow.decision.future": "Nuove sorgenti",
  "access.flow.decision.release": "Rilascio di Answer",
  "access.flow.decision.watches": "Watch",
  "access.flow.question.elicitation": "MCP elicitation: gli agenti possono chiederti di approvare nella loro app?",
  "access.flow.elicitation.help": "Le richieste degli agenti di questo livello che richiedono la tua approvazione, come una risposta trattenuta, si possono approvare dove parli con l'agente. Gli agenti che possono mostrare una scheda di approvazione la mostrano; gli altri un modulo o un link. Puoi sempre decidere nell'app o nel portale Omnesis, e vale la prima decisione.",
  "access.flow.elicitation.form": "Modalità modulo",
  "access.flow.elicitation.formHelp": "L'app dell'agente mostra l'approvazione, compresa la risposta che verrebbe condivisa, con Approva e Rifiuta. È la più rapida, ma la disegna l'app dell'agente, che riceve la risposta prima che tu decida.",
  "access.flow.elicitation.link": "Modalità link",
  "access.flow.elicitation.linkHelp": "L'app dell'agente rimanda a una pagina Omnesis dove decidi con la passkey o con l'accesso al portale.",
  "access.flow.elicitation.disabled": "Disattivata",
  "access.flow.elicitation.disabledHelp": "Le approvazioni si decidono solo nell'app Omnesis, nel portale o con il tuo hook di approvazione.",
  "access.flow.elicitation.summary.form": "Approva nell'app dell'agente",
  "access.flow.elicitation.summary.link": "Approva su una pagina Omnesis indicata dall'agente",
  "access.flow.elicitation.summary.disabled": "Approva solo in Omnesis",
  "access.flow.decision.elicitation": "MCP elicitation",
  "access.flow.boundary.otherShared": "Altri contenuti: condivisi",
  "access.flow.boundary.otherHidden": "Altri contenuti: nascosti",
  "access.flow.boundary.retained": "Filtro salvato avanzato · mantenuto",
  "access.flow.review.before": "Prima",
  "access.flow.review.after": "Dopo",
  "access.flow.selection.plain": {
    one: "{count} account selezionato",
    other: "{count} account selezionati",
  },
  "access.flow.selection.allContent": {
    one: "{count} account selezionato · tutti i contenuti",
    other: "{count} account selezionati · tutti i contenuti",
  },
  "access.flow.selection.filtered": {
    one: "{count} account selezionato · {filtered} filtrati",
    other: "{count} account selezionati · {filtered} filtrati",
  },
  "access.flow.review.linkedDirect": "Stesse sorgenti e stessi filtri di Answer",
  "access.flow.review.availabilityChanged": "La disponibilità degli account è cambiata.",
  "access.flow.future.blockedFor": "{capability}: bloccate",
  "access.flow.future.automaticFor": "{capability}: automatiche",
  "access.flow.release.reviewedSummary": "Revisione della privacy · {policy}",
  "access.flow.review.noAccounts": "Nessun account selezionato.",
  "access.flow.review.noChanges": "Nessun permesso è cambiato.",
  "access.flow.review.unchangedAria": "Impostazioni invariate",
  "access.flow.review.unchanged": "Invariate",

  // views/access/level-exit-guard.js
  "access.flow.exit.leavePrompt": "Scartare le modifiche non salvate al livello di accesso?",
  "access.flow.exit.title": "Scartare questa bozza?",
  "access.flow.exit.body":
    "Il livello di accesso salvato non cambierà. Le scelte non salvate in questa bozza andranno perse.",
  "access.flow.exit.confirm": "Scarta la bozza",
  "access.flow.exit.cancel": "Continua a modificare",

  // views/access/approval-wizard.js
  "access.flow.phase.connection": "Connessione",
  "access.flow.phase.permissions": "Permessi",
  "access.flow.phase.data": "Dati",
  "access.flow.phase.review": "Revisione",
  "access.flow.approval.reviewHeading": "Rivedi l’accesso",

  // views/access/page-header.js
  "access.flow.header.backTo": "← Torna a {name}",
};
