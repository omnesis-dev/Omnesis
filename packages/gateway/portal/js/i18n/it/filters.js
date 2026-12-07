// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Italian catalog for source filters: the filter editor, its picker, preview
// and table, and a document's filter details and access view.

export const filters = {
  // Shared by the filter components
  "filters.common.loading": "Caricamento…",
  "filters.common.tryAgain": "Riprova",
  "filters.list.and": "{items} e {last}",
  "filters.list.or": "{items} o {last}",

  // components/source-filter-editor.js
  "filters.editor.titleSaved": "Filtro della sorgente salvato",
  "filters.editor.titleMode": "Cosa vuoi condividere?",
  "filters.editor.titleBuilder": "Scegli i contenuti corrispondenti",
  "filters.editor.ariaLabel": "{title}: {source}, {account}, {capability}",
  "filters.editor.sourceFallback": "Sorgente",
  "filters.editor.modeAll": "Tutti i contenuti",
  "filters.editor.modeAllDetail": "Consenti tutti i contenuti di questo account.",
  "filters.editor.modeOnly": "Solo i contenuti corrispondenti",
  "filters.editor.modeOnlyDetail": "Continua per scegliere i filtri che stabiliscono quali contenuti vengono condivisi.",
  "filters.editor.modeExcept": "Tutto tranne i contenuti corrispondenti",
  "filters.editor.modeExceptDetail": "Continua per scegliere i filtri che stabiliscono quali contenuti non vengono mai condivisi.",
  "filters.editor.removesSaved": "In questo modo il filtro salvato per questo account viene rimosso.",
  "filters.editor.selectedHeading": "Filtri selezionati",
  "filters.editor.selectedCount": { one: "{n} selezionato", other: "{n} selezionati" },
  "filters.editor.searchAbove": "Cerca qui sopra per scegliere i contenuti corrispondenti.",
  "filters.editor.close": "Chiudi",
  "filters.editor.cancel": "Annulla",
  "filters.editor.back": "Indietro",
  "filters.editor.continue": "Continua",
  "filters.editor.done": "Fatto",
  "filters.editor.apply": "Applica filtro",
  "filters.editor.resyncError": "Impossibile avviare la risincronizzazione. Riprova.",

  // components/source-filter-fields.js
  "filters.fields.itemOne": "elemento",
  "filters.fields.itemMany": "elementi",
  "filters.fields.search": "Cerca {names}",
  "filters.fields.typePhone": "Telefono",
  "filters.fields.typeEmail": "Email",
  "filters.fields.typeDomain": "Dominio",
  "filters.fields.typeDevice": "Dispositivo",
  "filters.fields.typePerson": "Persona",
  "filters.fields.notInList": "Non più presente in questo account",
  "filters.fields.nameUnavailable": "Nome non disponibile",
  "filters.fields.loadError": "Impossibile caricare i filtri di questo account.",
  "filters.fields.resync": "Risincronizza {source}",
  "filters.fields.resyncing": "Risincronizzazione di {source}…",

  // components/source-filter-labels.js
  "filters.labels.savedSelection": "Selezione salvata",
  "filters.labels.savedNounSelection": "Selezione salvata ({noun})",

  // components/source-filter-picker.js
  "filters.picker.loadError": "Impossibile caricare questo elenco. La tua selezione è conservata.",
  "filters.picker.allDevices": "Tutti i dispositivi",
  "filters.picker.allItems": "Tutto ({nouns})",
  "filters.picker.choose": "Scegli: {nouns}",
  "filters.picker.location": "Posizione",
  "filters.picker.selectThis": "Seleziona questo elemento ({noun})",
  "filters.picker.selectThisDevice": "Seleziona questo dispositivo",
  "filters.picker.matching": { one: "{n} corrispondente", other: "{n} corrispondenti" },
  "filters.picker.open": "Apri {label}",
  "filters.picker.noMatch": "Nessun risultato ({nouns}) per questa ricerca.",
  "filters.picker.empty": "Nessun elemento ({nouns}) qui.",
  "filters.picker.loadMore": "Carica altri",
  "filters.picker.matchedBy": {
    one: "Corrisponde tramite questo indirizzo",
    other: "Corrisponde tramite uno qualsiasi di questi {n} indirizzi",
  },
  "filters.picker.andMore": { one: "e {n} altro", other: "e altri {n}" },
  "filters.identifier.email": "Indirizzo email",
  "filters.identifier.domain": "Dominio",
  "filters.identifier.phone": "Numero di telefono",
  "filters.identifier.addEmail": "Aggiungi un'email",
  "filters.identifier.addDomain": "Aggiungi un dominio",
  "filters.identifier.addPhone": "Aggiungi un numero di telefono",
  "filters.identifier.addEmailDomain": "Aggiungi un'email o un dominio",
  "filters.identifier.addEmailPhone": "Aggiungi un'email o un numero di telefono",
  "filters.identifier.addDomainPhone": "Aggiungi un dominio o un numero di telefono",
  "filters.identifier.addEmailDomainPhone": "Aggiungi un'email, un dominio o un numero di telefono",
  "filters.identifier.type": "Tipo",
  "filters.identifier.value": "Valore",
  "filters.identifier.add": "Aggiungi",
  "filters.identifier.checkError": "Impossibile verificarlo. Riprova.",

  // components/source-filter-preview.js
  "filters.preview.countsUnavailable": "Impossibile caricare i conteggi.",
  "filters.preview.ariaLabel": "Anteprima del filtro",
  "filters.preview.shared": { one: "{n} condiviso", other: "{n} condivisi" },
  "filters.preview.hidden": { one: "{n} nascosto", other: "{n} nascosti" },

  // components/source-filter-state.js
  "filters.state.savedFilter": "Filtro salvato",
  "filters.state.uneditable": "Questo filtro usa impostazioni che questo editor non può modificare. Resta in vigore così come è stato salvato.",
  "filters.state.editingOff": "Per modificare i filtri delle sorgenti serve la modalità sperimentale. Questo filtro salvato resta in vigore ed è mostrato qui.",
  "filters.state.selectOne": "Seleziona almeno un elemento.",
  "filters.state.tooMany": {
    one: "Un filtro può includere al massimo {n} elemento.",
    other: "Un filtro può includere al massimo {n} elementi.",
  },

  // components/source-filter-table.js
  "filters.table.counting": "Conteggio in corso",
  "filters.table.countingRecords": "Conteggio in corso…",
  "filters.table.ariaLabel": "Filtri selezionati",
  "filters.table.type": "Tipo",
  "filters.table.value": "Valore",
  "filters.table.matches": "Corrispondenze",
  "filters.table.actions": "Azioni",
  "filters.table.added": "Aggiunto",
  "filters.table.removed": "Rimosso",
  "filters.table.selectionId": "ID selezione: {id}",
  "filters.table.loadingName": "Caricamento del nome…",
  "filters.table.nameUnavailableSaved": "Nome non disponibile · selezione salvata",
  "filters.table.countUnavailable": "Conteggio delle corrispondenze non disponibile",
  "filters.table.remove": "Rimuovi",
  "filters.table.removeItem": "Rimuovi {label}",
  "filters.table.empty": "Nessun filtro selezionato",

  // components/source-account-header.js
  "filters.account.connected": "Account collegato",
  "filters.account.goneWithAccount": "{account} · non più collegato",
  "filters.account.gone": "non più collegato",

  // components/document-filter-details.js
  "filters.details.notRecorded": "Non registrato",
  "filters.details.none": "Nessuno",
  "filters.details.title": "Dettagli per i filtri",
  "filters.details.sourceVersion": "Versione della sorgente",

  // views/document-access.js
  "filters.docAccess.canRead": "Può leggere",
  "filters.docAccess.cannotRead": "Non può leggere",
  "filters.docAccess.integration": "Integrazione",
  "filters.docAccess.agentsUsing": "Agenti che usano {level}",
  "filters.docAccess.noConnections": "Nessuna connessione",
  "filters.docAccess.untitled": "Senza titolo",
  "filters.docAccess.noLevels": "Non ci sono livelli di accesso, quindi nessun agente può leggere questo documento.",
  "filters.docAccess.loadError": "Impossibile caricare questa pagina.",
  "filters.docAccess.back": "← Torna al documento",
  "filters.docAccess.title": "Chi può leggere questo documento?",
  "filters.docAccess.checking": "Verifica di ogni livello di accesso…",
  "filters.docAccess.gone": "Questo documento non esiste più.",
};
