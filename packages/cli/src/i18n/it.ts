// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { CliCatalog } from "./en.js";

export const it: CliCatalog = {
  // main.ts
  "cli.main.description":
    "Indicizza e cerca in tutta la tua vita digitale. Completamente locale, completamente privato.",
  "cli.main.cfAccessWarn":
    "Attenzione: il token di servizio Cloudflare Access non è stato caricato: {error}",
  "cli.main.insecureTlsWarn":
    "Attenzione: OMNESIS_INSECURE_TLS è impostato — verifica dei certificati TLS disabilitata",
  "cli.main.tlsTrustFailed": "Verifica TLS non riuscita: {error}",

  // status-render.ts
  "cli.status.restartCollector": "Riavvia il collector.",
  "cli.status.executable": "eseguibile:",
  "cli.status.processed": "{count} elaborati",
  "cli.status.onDisk": "(su disco: {size})",
  "cli.status.dbSize": "(DB: {size})",
  "cli.status.title": "Stato Omnesis",
  "cli.status.col.source": "Sorgente",
  "cli.status.col.state": "Stato",
  "cli.status.col.count": "Conteggio",
  "cli.status.col.idx": "Idx",
  "cli.status.col.size": "Dim.",
  "cli.status.col.synced": "Sincr.",
  "cli.status.col.int": "Int",
  "cli.status.col.ingestedRange": "Intervallo acquisito",
  "cli.status.col.indexedRange": "Intervallo indicizzato",
  "cli.status.sourcesAffected": {
    one: " ({count} sorgente interessata)",
    other: " ({count} sorgenti interessate)",
  },
  "cli.status.seeBelow": " — vedi sotto",
  "cli.status.behind": "forse in ritardo",
  "cli.currency.everythingThrough": "Tutto fino a: {time}",
  "cli.currency.lastLooked": "Ultimo controllo: {time}",
  "cli.currency.read":
    "Omnesis può consultare questa sorgente, ma non può dimostrare che non manchi nulla.",
  "cli.currency.unconfirmed": "Nessuna lettura ha ancora confermato che sia arrivato tutto.",
  "cli.currency.clock": "La versione di Omnesis su questo dispositivo non lo segnala ancora.",
  "cli.currency.never": "Nessuna lettura è ancora terminata.",
  "cli.currency.setAside": "Omnesis non sta aspettando questo dispositivo.",
  "cli.status.since": "(dal {iso})",
  "cli.status.accessRequired": "Accesso richiesto",
  "cli.status.indexMigration": "Migrazione indice",
  "cli.status.migratingTo": "migrazione verso",
  "cli.status.migrationLive": "ricerca attiva su {model} — passaggio automatico al termine",
  "cli.status.indexBuild": "Creazione indice",
  "cli.status.building": "creazione",
  "cli.status.buildLimited": "ricerca semantica limitata fino al completamento",
  "cli.status.semanticDegraded": "Ricerca semantica degradata",
  "cli.status.keywordOnly": "solo ricerca per parole chiave: {reason}",
  "cli.status.notEnoughMemory": "memoria insufficiente",
  "cli.status.giveMoreMemory":
    "assegna più memoria al gateway (gateway.memoryLimitMb o il limite del container), poi riavvialo",
  "cli.status.inferenceDegraded": "Configurazione inferenza degradata",
  "cli.status.processHealth": "Salute processo",
  "cli.status.oneMinWindow": "(finestra 1 min)",
  "cli.status.eventLoop": "Event loop",
  "cli.status.cpu": "CPU",
  "cli.status.memory": "Memoria",
  "cli.status.gcPauses": "Pause GC",
  "cli.status.gcPausesCount": "{count} pause",
  "cli.status.gateway": "Gateway",
  "cli.status.devices": "dispositivi:",

  // doctor-render.ts
  "cli.doctor.title": "Omnesis Doctor",
  "cli.doctor.errors": {
    one: "{count} errore",
    other: "{count} errori",
  },
  "cli.doctor.zeroErrors": "0 errori",
  "cli.doctor.warnings": {
    one: "{count} avviso",
    other: "{count} avvisi",
  },
  "cli.doctor.zeroWarnings": "0 avvisi",
  "cli.doctor.allClear": "Tutto ok — nessun problema bloccante rilevato.",
  "cli.doctor.blockingFound": {
    one: "Trovato {count} problema bloccante — vedi le righe ✗ sopra.",
    other: "Trovati {count} problemi bloccanti — vedi le righe ✗ sopra.",
  },

  // whoami.ts
  "cli.whoami.spinner": "Risoluzione identità",
  "cli.whoami.unauthorized":
    "Non autorizzato — nessun token valido. Imposta OMNESIS_TOKEN o abbina un dispositivo.",
  "cli.whoami.gatewayError": "Il gateway ha restituito {status}",
  "cli.whoami.title": "Identità",
  "cli.whoami.device": "Dispositivo:",
  "cli.whoami.portalSession": "(sessione portale)",
  "cli.whoami.deviceId": "ID dispositivo:",
  "cli.whoami.tokenId": "ID token:",
  "cli.whoami.scopes": "Ambiti:",
  "cli.whoami.none": "(nessuno)",

  // health.ts
  "cli.health.spinner": "Verifica salute gateway",
  "cli.health.healthy": "sano",
  "cli.health.unhealthy": "non sano",
  "cli.health.line": "Gateway: {status}",

  // search.ts
  "cli.search.usage": "Uso: omnesis search <query> [--limit N] [-v]",
  "cli.search.limitInt": "--limit deve essere un intero",
  "cli.search.spinner": 'Ricerca di "{query}"',
  "cli.search.failed": "Ricerca non riuscita: {status}",
  "cli.search.invalidAgentCtx": "Risposta ricerca contesto agente non valida",
  "cli.search.pipelineDebug": "── Debug Pipeline ──",
  "cli.search.queryLabel": 'Query:     "{query}"',
  "cli.search.effectiveLabel": 'Effettiva: "{query}"',
  "cli.search.timingLabel": "Tempi:     {stages}",
  "cli.search.noResults": 'Nessun risultato trovato per "{query}"',

  // show.ts
  "cli.show.usage": "Uso: omnesis show <id>",
  "cli.show.spinner": "Caricamento documento {id}",
  "cli.show.ambiguous": "Prefisso ID ambiguo. Corrispondenze: {matches}",
  "cli.show.requestFailed": "La richiesta ha restituito {status}",
  "cli.show.document": "Documento",
  "cli.show.title": "Titolo:",
  "cli.show.source": "Sorgente:",
  "cli.show.provider": "Provider:",
  "cli.show.created": "Creato:",
  "cli.show.updated": "Aggiornato:",
  "cli.show.url": "URL:",
  "cli.show.type": "Tipo:",
  "cli.show.relevance": "Rilevanza:",
  "cli.show.people": "Persone",
  "cli.show.role.sender": "Mittente",
  "cli.show.role.author": "Autore",
  "cli.show.role.recipient": "Destinatari",
  "cli.show.role.attendee": "Partecipanti",
  "cli.show.role.participant": "Partecipanti",
  "cli.show.role.owner": "Proprietario",
  "cli.show.role.contact": "Contatto",
  "cli.show.role.mentioned": "Menzionati",

  // pause.ts & resume.ts
  "cli.sources.loading": "Caricamento sorgenti",
  "cli.sources.noneRegistered": "Nessuna sorgente registrata.",
  "cli.sources.noneRunning": "Nessuna sorgente attiva da mettere in pausa.",
  "cli.sources.pausePrompt": "Quali sorgenti vuoi mettere in pausa?",
  "cli.sources.nonePaused": "Nessuna sorgente in pausa da riprendere.",
  "cli.sources.resumePrompt": "Quali sorgenti vuoi riprendere?",
  "cli.sources.cancelled": "Annullato.",
};
