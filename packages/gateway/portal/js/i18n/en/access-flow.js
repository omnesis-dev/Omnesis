// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// English catalog for the guided access level flow: the steps that choose an
// access level's permissions, data and privacy, and the review of its changes.

export const accessFlow = {
  // Actions shared by the flow's pages
  "access.flow.action.back": "Back",
  "access.flow.action.change": "Change",
  "access.flow.action.continue": "Continue",
  "access.flow.action.done": "Done",
  "access.flow.action.reviewChanges": "Review changes",

  // views/access/level-flow.js
  "access.flow.page.name": "What should this access level be called?",
  "access.flow.page.review": "Ready to create this access level?",
  "access.flow.page.overview": "What would you like to change?",
  "access.flow.page.changes": "Review your changes",
  "access.flow.progress.label": "Progress",
  "access.flow.progress.finalReview": "Final review",
  "access.flow.progress.updateDecision": "Update your decision",
  "access.flow.progress.create": "Create access level",
  "access.flow.progress.edit": "Edit access level",
  "access.flow.progress.editDecision": "Edit decision",

  // views/access/level-flow-state.js
  "access.flow.boundary.notShared": "Not shared",
  "access.flow.boundary.allContent": "All content",
  "access.flow.boundary.filtered": {
    one: "{mode} · {count} item",
    other: "{mode} · {count} items",
  },

  // views/access/level-decisions.js
  "access.flow.question.answerData": "Which sources can Answer use?",
  "access.flow.question.directData": "Which sources can Direct read?",
  "access.flow.question.directDetail":
    "Direct allows the agent to read allowed original records directly without Answer’s privacy review.",
  "access.flow.question.future": "What about new sources?",
  "access.flow.question.release": "How should answers be released?",
  "access.flow.question.watches": "Can agents keep watches?",
  "access.flow.direct.sameAsAnswer": "Use same sources and filters as Answer",
  "access.flow.direct.ownSources": "Choose different sources",
  "access.flow.info.about": "About {topic}",
  "access.flow.release.reviewed": "Review answers with a privacy policy",
  "access.flow.release.reviewedTopic": "privacy review",
  "access.flow.release.reviewedInfo":
    "The selected privacy policy reviews each answer before it is released.",
  "access.flow.release.policyAria": "Answer privacy policy",
  "access.flow.release.unreviewed": "Release without privacy review",
  "access.flow.release.unreviewedTopic": "automatic release",
  "access.flow.release.unreviewedInfo":
    "The agent can only see data from allowed records, but no privacy reviewer checks the answer.",
  "access.flow.watches.off": "No watches",
  "access.flow.watches.policy": "Follow the privacy policy",
  "access.flow.watches.ask": "Ask me for every watch",
  "access.flow.watches.needsEverySource":
    "Agents learn what a watch saw only by asking Answer, so watches need Answer to use every source, including new ones.",
  "access.flow.watches.needsUnfiltered":
    "Agents learn what a watch saw only by asking Answer, so watches need Answer to use every source, including new ones, with no filters.",
  "access.flow.watches.changeAnswer": "Change Answer’s sources",
  "access.flow.watches.none": "No watches",
  "access.flow.future.answerAndDirect": "Answer and Direct",
  "access.flow.future.keepBlocked": "Keep new sources blocked",
  "access.flow.future.keepBlockedDetail": "I will allow each new source when I am ready.",
  "access.flow.future.allow": "Allow new sources automatically",
  "access.flow.future.allowDetail": "New sources will be included without another approval.",

  // views/access/level-data-decision.js
  "access.flow.data.selectionAria": "{capability} source selection",
  "access.flow.data.find": "Find a source",
  "access.flow.data.allowedCount": "{allowed} of {total} allowed",
  "access.flow.data.shareAccountAria": "Share {source} {account}",
  "access.flow.data.shareSourceAria": "Share {source} account",
  "access.flow.data.view": "View",
  "access.flow.data.changeContentAria": "Change {source} content",
  "access.flow.data.viewContentAria": "View {source} content",
  "access.flow.data.noAccounts":
    "No connected accounts are available. Connect a source before granting data access.",
  "access.flow.data.noMatch": "No accounts match this search.",

  // views/access/level-review.js
  "access.flow.decision.name": "Name",
  "access.flow.decision.permissions": "Permissions",
  "access.flow.decision.answerData": "Answer data",
  "access.flow.decision.directData": "Direct data",
  "access.flow.decision.future": "New sources",
  "access.flow.decision.release": "Answer release",
  "access.flow.decision.watches": "Watches",
  "access.flow.question.approvals": "Approve from the agent's app",
  "access.flow.approvals.help": "You can always approve in the Omnesis app, the portal or your webhook.",
  "access.flow.approvals.cards": "Cards in chat apps",
  "access.flow.approvals.cardsHelp": "For apps that can show cards, such as ChatGPT and Claude.",
  "access.flow.approvals.terminal": "Questions in the terminal",
  "access.flow.approvals.terminalHelp": "For terminal agents that support it, such as Claude Code. The agent waits until you answer there.",
  "access.flow.approvals.show": "What to show",
  "access.flow.approvals.showAnswer": "The answer, with buttons to share it or not",
  "access.flow.approvals.showLink": "A link to review and approve the answer in Omnesis",
  "access.flow.approvals.summary.none": "Only in Omnesis",
  "access.flow.approvals.summary.cards": "Cards in chat apps",
  "access.flow.approvals.summary.terminal": "Questions in the terminal",
  "access.flow.approvals.summary.both": "Cards in chat apps and questions in the terminal",
  "access.flow.approvals.summary.link": "{where}, with a link",
  "access.flow.decision.approvals": "Approve from the agent's app",
  "access.flow.boundary.otherShared": "Other content: shared",
  "access.flow.boundary.otherHidden": "Other content: hidden",
  "access.flow.boundary.retained": "Advanced saved filter · retained",
  "access.flow.review.before": "Before",
  "access.flow.review.after": "After",
  "access.flow.selection.plain": {
    one: "{count} account selected",
    other: "{count} accounts selected",
  },
  "access.flow.selection.allContent": {
    one: "{count} account selected · all content",
    other: "{count} accounts selected · all content",
  },
  "access.flow.selection.filtered": {
    one: "{count} account selected · {filtered} filtered",
    other: "{count} accounts selected · {filtered} filtered",
  },
  "access.flow.review.linkedDirect": "Same sources and filters as Answer",
  "access.flow.review.availabilityChanged": "Account availability changed.",
  "access.flow.future.blockedFor": "{capability}: Blocked",
  "access.flow.future.automaticFor": "{capability}: Automatic",
  "access.flow.release.reviewedSummary": "Privacy review · {policy}",
  "access.flow.review.noAccounts": "No accounts selected.",
  "access.flow.review.noChanges": "No permissions have changed.",
  "access.flow.review.unchangedAria": "Unchanged settings",
  "access.flow.review.unchanged": "Unchanged",

  // views/access/level-exit-guard.js
  "access.flow.exit.leavePrompt": "Discard your unsaved access-level changes?",
  "access.flow.exit.title": "Discard this draft?",
  "access.flow.exit.body":
    "Your saved access level will not change. Unsaved choices in this draft will be lost.",
  "access.flow.exit.confirm": "Discard draft",
  "access.flow.exit.cancel": "Keep editing",

  // views/access/approval-wizard.js
  "access.flow.phase.connection": "Connection",
  "access.flow.phase.permissions": "Permissions",
  "access.flow.phase.data": "Data",
  "access.flow.phase.review": "Review",
  "access.flow.approval.reviewHeading": "Review access",

  // views/access/page-header.js
  "access.flow.header.backTo": "← Back to {name}",
};
