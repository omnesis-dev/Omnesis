// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The portal's source catalog. Keys are semantic and grouped by area; a value
// is a string with `{name}` placeholders, or plural forms `{ one, other }`
// chosen by the `count` parameter. Every key here needs a translation in each
// other catalog under js/i18n/; `i18n.test.ts` names what is missing.

export const en = {
  "watches.estimate.unknown": "Historical replay could not estimate this watch’s firing rate.",
  "watches.estimate.candidates": "Recent history suggests about {rate} candidates per day for the judge to check. The actual firing rate may be lower.",
  "watches.estimate.firings": "Recent history suggests about {rate} firings per day.",
  "watches.estimate.title": "Expected activity",
  "watches.estimate.needsApproval": "Needs your approval",
  "watches.estimate.incomplete": "{count} historical document revisions were unavailable. This estimate is incomplete.",
  "watches.estimate.shortWindow": "Less than a day of activity was available. The estimate uses a one-day minimum; new activity may differ.",
  "watches.estimate.samples": "Replay samples ({count})",
  "watches.estimate.missingSample": "Event {seq} · document no longer available",
  "watches.requests.dismiss": "Dismiss request",
  "watches.history": "Watch history",

  "time.justNow": "just now",
  "time.never": "never",

  "settings.language": "Language",
  "settings.language.auto": "Automatic",
  "settings.appearance": "Appearance",
  "settings.appearance.system": "System",
  "settings.appearance.light": "Light",
  "settings.appearance.dark": "Dark",
  "audit.timeline.all": "All activity",
  "audit.timeline.answers": "Answers",
  "audit.timeline.direct": "Direct",
  "audit.timeline.watches": "Watches",
  "audit.timeline.agent": "Agent",
  "audit.timeline.allAgents": "All agents",
  "audit.timeline.outcome": "Outcome",
  "audit.timeline.pendingLabel": "Watches waiting for your decision",
  "audit.timeline.pendingOne": "One watch is waiting for you",
  "audit.timeline.pendingMany": "{count} watches are waiting for you",
  "audit.timeline.loading": "Loading audit activity…",
  "audit.timeline.retry": "Retry",
  "audit.timeline.emptyMatch": "No matching activity loaded",
  "audit.timeline.emptyDirect": "No Direct reads recorded",
  "audit.timeline.emptyAnswer": "Nothing has left this machine",
  "audit.timeline.empty": "No activity recorded",
  "audit.timeline.lookBack": "Load older activity to look further back.",
  "audit.timeline.emptyHint": "Questions, Direct reads and watch activity appear here as agents use Omnesis.",
  "audit.timeline.loadingOlder": "Loading older activity…",
  "audit.timeline.loadOlder": "Load older activity",
  "audit.timeline.stalled": "Older activity could not be paged completely. Refresh to try again.",
  "audit.timeline.filterLabel": "Filter audit by {label}: {selected}",
  "audit.timeline.loadError": "Could not load {label}: {error}",
  "audit.timeline.directLimit": "Direct history is limited to its {limit} most recent sessions. The timeline shows activity newer than {date}.",
  "watches.delivery.unconfirmed": "Delivery not confirmed",
  "watches.delivery.missingReceipt": "No delivery receipt was found for this match. Delivery settings shows the current route and available checks.",
  "watches.delivery.settings": "Check delivery settings",
};
