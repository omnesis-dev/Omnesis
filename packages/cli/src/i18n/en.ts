// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { PluralForms } from "@omnesis/core/i18n";

export const en = {
  // main.ts
  "cli.main.description": "Index and search your entire digital life. Fully local, fully private.",
  "cli.main.cfAccessWarn": "Warning: the Cloudflare Access service token was not loaded: {error}",
  "cli.main.insecureTlsWarn":
    "Warning: OMNESIS_INSECURE_TLS is set — TLS certificate verification disabled",
  "cli.main.tlsTrustFailed": "TLS trust failed: {error}",

  // status-render.ts
  "cli.status.restartCollector": "Restart the collector.",
  "cli.status.executable": "executable:",
  "cli.status.processed": "{count} processed",
  "cli.status.onDisk": "(on disk: {size})",
  "cli.status.dbSize": "(DB: {size})",
  "cli.status.title": "Omnesis Status",
  "cli.status.col.source": "Source",
  "cli.status.col.state": "State",
  "cli.status.col.count": "Count",
  "cli.status.col.idx": "Idx",
  "cli.status.col.size": "Size",
  "cli.status.col.synced": "Synced",
  "cli.status.col.int": "Int",
  "cli.status.col.ingestedRange": "Ingested Range",
  "cli.status.col.indexedRange": "Indexed Range",
  "cli.status.sourcesAffected": {
    one: " ({count} source affected)",
    other: " ({count} sources affected)",
  },
  "cli.status.seeBelow": " — see below",
  "cli.status.behind": "may be behind",
  "cli.currency.everythingThrough": "Everything through {time}",
  "cli.currency.lastLooked": "Last looked {time}",
  "cli.currency.read":
    "Omnesis can look at this source, but it can’t prove that nothing is missing.",
  "cli.currency.unconfirmed": "No read has confirmed yet that everything arrived.",
  "cli.currency.clock": "The version of Omnesis on this device doesn’t report this yet.",
  "cli.currency.never": "No read has finished yet.",
  "cli.currency.setAside": "Omnesis is not waiting for this device.",
  "cli.status.since": "(since {iso})",
  "cli.status.accessRequired": "Access Required",
  "cli.status.indexMigration": "Index Migration",
  "cli.status.migratingTo": "migrating to",
  "cli.status.migrationLive": "search live on {model} — switches automatically when ready",
  "cli.status.indexBuild": "Index Build",
  "cli.status.building": "building",
  "cli.status.buildLimited": "semantic search limited until the build completes",
  "cli.status.semanticDegraded": "Semantic Search Degraded",
  "cli.status.keywordOnly": "keyword search only: {reason}",
  "cli.status.notEnoughMemory": "not enough memory",
  "cli.status.giveMoreMemory":
    "give the gateway more memory (gateway.memoryLimitMb or the container's limit), then restart it",
  "cli.status.inferenceDegraded": "Inference Config Degraded",
  "cli.status.processHealth": "Process Health",
  "cli.status.oneMinWindow": "(1 min window)",
  "cli.status.eventLoop": "Event loop",
  "cli.status.cpu": "CPU",
  "cli.status.memory": "Memory",
  "cli.status.gcPauses": "GC pauses",
  "cli.status.gcPausesCount": "{count} pauses",
  "cli.status.gateway": "Gateway",
  "cli.status.devices": "devices:",

  // doctor-render.ts
  "cli.doctor.title": "Omnesis Doctor",
  "cli.doctor.errors": {
    one: "{count} error",
    other: "{count} errors",
  },
  "cli.doctor.zeroErrors": "0 errors",
  "cli.doctor.warnings": {
    one: "{count} warning",
    other: "{count} warnings",
  },
  "cli.doctor.zeroWarnings": "0 warnings",
  "cli.doctor.allClear": "All clear — no blocking problems detected.",
  "cli.doctor.blockingFound": {
    one: "{count} blocking problem found — see the ✗ lines above.",
    other: "{count} blocking problems found — see the ✗ lines above.",
  },

  // whoami.ts
  "cli.whoami.spinner": "Resolving identity",
  "cli.whoami.unauthorized": "Unauthorized — no valid token. Set OMNESIS_TOKEN or pair a device.",
  "cli.whoami.gatewayError": "Gateway returned {status}",
  "cli.whoami.title": "Identity",
  "cli.whoami.device": "Device:",
  "cli.whoami.portalSession": "(portal session)",
  "cli.whoami.deviceId": "Device ID:",
  "cli.whoami.tokenId": "Token ID:",
  "cli.whoami.scopes": "Scopes:",
  "cli.whoami.none": "(none)",

  // health.ts
  "cli.health.spinner": "Checking gateway health",
  "cli.health.healthy": "healthy",
  "cli.health.unhealthy": "unhealthy",
  "cli.health.line": "Gateway: {status}",

  // search.ts
  "cli.search.usage": "Usage: omnesis search <query> [--limit N] [-v]",
  "cli.search.limitInt": "--limit must be an integer",
  "cli.search.spinner": 'Searching "{query}"',
  "cli.search.failed": "Search failed: {status}",
  "cli.search.invalidAgentCtx": "Invalid agent context search response",
  "cli.search.pipelineDebug": "── Pipeline Debug ──",
  "cli.search.queryLabel": 'Query:    "{query}"',
  "cli.search.effectiveLabel": 'Effective: "{query}"',
  "cli.search.timingLabel": "Timing:   {stages}",
  "cli.search.noResults": 'No results found for "{query}"',

  // show.ts
  "cli.show.usage": "Usage: omnesis show <id>",
  "cli.show.spinner": "Loading document {id}",
  "cli.show.ambiguous": "Ambiguous ID prefix. Matches: {matches}",
  "cli.show.requestFailed": "Request returned {status}",
  "cli.show.document": "Document",
  "cli.show.title": "Title:",
  "cli.show.source": "Source:",
  "cli.show.provider": "Provider:",
  "cli.show.created": "Created:",
  "cli.show.updated": "Updated:",
  "cli.show.url": "URL:",
  "cli.show.type": "Type:",
  "cli.show.relevance": "Relevance:",
  "cli.show.people": "People",
  "cli.show.role.sender": "Sender",
  "cli.show.role.author": "Author",
  "cli.show.role.recipient": "Recipients",
  "cli.show.role.attendee": "Attendees",
  "cli.show.role.participant": "Participants",
  "cli.show.role.owner": "Owner",
  "cli.show.role.contact": "Contact",
  "cli.show.role.mentioned": "Mentioned",

  // pause.ts & resume.ts
  "cli.sources.loading": "Loading sources",
  "cli.sources.noneRegistered": "No sources registered.",
  "cli.sources.noneRunning": "No running sources to pause.",
  "cli.sources.pausePrompt": "Which sources would you like to pause?",
  "cli.sources.nonePaused": "No paused sources to resume.",
  "cli.sources.resumePrompt": "Which sources would you like to resume?",
  "cli.sources.cancelled": "Cancelled.",
} as const satisfies Record<string, string | PluralForms>;

export type CliI18nKey = keyof typeof en;
export type CliCatalog = {
  [K in CliI18nKey]: (typeof en)[K] extends string ? string : PluralForms;
};
