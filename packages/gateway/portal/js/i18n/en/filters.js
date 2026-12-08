// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// English catalog for source filters: the filter editor, its picker, preview
// and table, and a document's filter details and access view.

export const filters = {
  // Shared by the filter components
  "filters.common.loading": "Loading…",
  "filters.common.tryAgain": "Try again",
  "filters.list.and": "{items} and {last}",
  "filters.list.or": "{items} or {last}",

  // components/source-filter-editor.js
  "filters.editor.titleSaved": "Saved source filter",
  "filters.editor.titleMode": "What should be shared?",
  "filters.editor.titleBuilder": "Choose matching content",
  "filters.editor.ariaLabel": "{title}: {source}, {account}, {capability}",
  "filters.editor.sourceFallback": "Source",
  "filters.editor.modeAll": "All content",
  "filters.editor.modeAllDetail": "Allow all content from this account.",
  "filters.editor.modeOnly": "Only matching content",
  "filters.editor.modeOnlyDetail": "Continue to select filters that define which content gets shared.",
  "filters.editor.modeExcept": "Everything except matching content",
  "filters.editor.modeExceptDetail": "Continue to select filters that define which content never gets shared.",
  "filters.editor.removesSaved": "This removes the saved filter for this account.",
  "filters.editor.selectedHeading": "Selected filters",
  "filters.editor.selectedCount": { one: "{n} selected", other: "{n} selected" },
  "filters.editor.searchAbove": "Search above to choose matching content.",
  "filters.editor.close": "Close",
  "filters.editor.cancel": "Cancel",
  "filters.editor.back": "Back",
  "filters.editor.continue": "Continue",
  "filters.editor.done": "Done",
  "filters.editor.apply": "Apply filter",
  "filters.editor.resyncError": "The resync could not start. Try again.",

  // components/source-filter-fields.js
  "filters.fields.itemOne": "item",
  "filters.fields.itemMany": "items",
  "filters.fields.search": "Search {names}",
  "filters.fields.typePhone": "Phone",
  "filters.fields.typeEmail": "Email",
  "filters.fields.typeDomain": "Domain",
  "filters.fields.typeDevice": "Device",
  "filters.fields.typePerson": "Person",
  "filters.fields.notInList": "No longer in this account",
  "filters.fields.nameUnavailable": "Name unavailable",
  "filters.fields.loadError": "This account’s filters could not be loaded.",
  "filters.fields.resync": "Resync {source}",
  "filters.fields.resyncing": "Resyncing {source}…",

  // components/source-filter-labels.js
  "filters.labels.savedSelection": "Saved selection",
  "filters.labels.savedNounSelection": "Saved {noun} selection",

  // components/source-filter-picker.js
  "filters.picker.loadError": "This list could not be loaded. Your selection is kept.",
  "filters.picker.allDevices": "All devices",
  "filters.picker.allItems": "All {nouns}",
  "filters.picker.choose": "Choose {nouns}",
  "filters.picker.location": "Location",
  "filters.picker.selectThis": "Select this {noun}",
  "filters.picker.selectThisDevice": "Select this device",
  "filters.picker.matching": { one: "{n} matching", other: "{n} matching" },
  "filters.picker.open": "Open {label}",
  "filters.picker.noMatch": "No {nouns} match this search.",
  "filters.picker.empty": "No {nouns} here.",
  "filters.picker.loadMore": "Load more",
  "filters.picker.matchedBy": {
    one: "Matched by this address",
    other: "Matched by any of these {n} addresses",
  },
  "filters.picker.andMore": { one: "and {n} more", other: "and {n} more" },
  "filters.identifier.email": "Email address",
  "filters.identifier.domain": "Domain",
  "filters.identifier.phone": "Phone number",
  "filters.identifier.addEmail": "Add an email",
  "filters.identifier.addDomain": "Add a domain",
  "filters.identifier.addPhone": "Add a phone number",
  "filters.identifier.addEmailDomain": "Add an email or domain",
  "filters.identifier.addEmailPhone": "Add an email or phone number",
  "filters.identifier.addDomainPhone": "Add a domain or phone number",
  "filters.identifier.addEmailDomainPhone": "Add an email, domain or phone number",
  "filters.identifier.type": "Type",
  "filters.identifier.value": "Value",
  "filters.identifier.add": "Add",
  "filters.identifier.checkError": "This could not be checked. Try again.",

  // components/source-filter-preview.js
  "filters.preview.countsUnavailable": "Counts could not be loaded.",
  "filters.preview.ariaLabel": "Filter preview",
  "filters.preview.shared": { one: "{n} shared", other: "{n} shared" },
  "filters.preview.hidden": { one: "{n} hidden", other: "{n} hidden" },

  // components/source-filter-state.js
  "filters.state.savedFilter": "Saved filter",
  "filters.state.uneditable": "This filter uses settings this editor cannot change. It stays in force as saved.",
  "filters.state.editingOff": "Source filter editing is turned off in Omnesis Lab. This saved filter stays in force and is shown here.",
  "filters.state.selectOne": "Select at least one item.",
  "filters.state.tooMany": {
    one: "A filter can include at most {n} item.",
    other: "A filter can include at most {n} items.",
  },

  // components/source-filter-table.js
  "filters.table.counting": "Counting",
  "filters.table.countingRecords": "Counting…",
  "filters.table.ariaLabel": "Selected filters",
  "filters.table.type": "Type",
  "filters.table.value": "Value",
  "filters.table.matches": "Matches",
  "filters.table.actions": "Actions",
  "filters.table.added": "Added",
  "filters.table.removed": "Removed",
  "filters.table.selectionId": "Selection ID: {id}",
  "filters.table.loadingName": "Loading name…",
  "filters.table.nameUnavailableSaved": "Name unavailable · saved selection",
  "filters.table.countUnavailable": "Matching count unavailable",
  "filters.table.remove": "Remove",
  "filters.table.removeItem": "Remove {label}",
  "filters.table.empty": "No filters selected",

  // components/source-account-header.js
  "filters.account.connected": "Connected account",
  "filters.account.goneWithAccount": "{account} · no longer connected",
  "filters.account.gone": "no longer connected",

  // components/document-filter-details.js
  "filters.details.notRecorded": "Not recorded",
  "filters.details.none": "None",
  "filters.details.title": "Filter details",
  "filters.details.sourceVersion": "Source version",

  // views/document-access.js
  "filters.docAccess.canRead": "Can read",
  "filters.docAccess.cannotRead": "Can’t read",
  "filters.docAccess.integration": "Integration",
  "filters.docAccess.agentsUsing": "Agents using {level}",
  "filters.docAccess.noConnections": "No connections",
  "filters.docAccess.untitled": "Untitled",
  "filters.docAccess.noLevels": "There are no access levels, so no agent can read this document.",
  "filters.docAccess.loadError": "This page could not be loaded.",
  "filters.docAccess.back": "← Back to document",
  "filters.docAccess.title": "Who can read this?",
  "filters.docAccess.checking": "Checking each access level…",
  "filters.docAccess.gone": "This document no longer exists.",
};
