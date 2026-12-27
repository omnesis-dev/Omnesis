// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { brainLabels, resolveSection } from "./brain-sections.js";
import { capabilityTitle } from "./capability-text.js";
import { t } from "./i18n.js";
import { navigate } from "./router.js";

/** Only intercept an ordinary activation; browser shortcuts keep their meaning. */
export function isPlainNavigation(event) {
  const target = event.currentTarget?.getAttribute?.("target") ?? event.currentTarget?.target;
  const targetName = typeof target === "string" ? target : target?.baseVal ?? "";
  return !event.defaultPrevented && (event.button == null || event.button === 0)
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    && (!targetName || targetName === "_self")
    && !event.currentTarget?.hasAttribute?.("download");
}

/**
 * A link's click handler that opens `href` in the portal for an ordinary
 * click, and leaves a modified one (new tab, new window) to the browser.
 */
export function plainNavigation(href) {
  return (event) => {
    if (!isPlainNavigation(event)) return;
    event.preventDefault();
    navigate(href);
  };
}

const LABEL_KEYS = {
  agent: "nav.label.agent", approvals: "shell.nav.approvals", search: "nav.label.search", document: "nav.label.document", people: "nav.label.people",
  sources: "nav.label.sources", "source-recent": "nav.label.sourceRecent", capture: "nav.label.capture",
  tasks: "nav.label.tasks", watches: "nav.label.watches", recordings: "nav.label.recordings", privacy: "nav.label.privacy", debug: "nav.label.debug", settings: "nav.label.settings",
  "browser-find": "nav.label.browserFind", "browser-notes": "nav.label.browserNotes",
};
const SECTION_KEYS = {
  brain: "brain.navigation.brain",
  sql: "nav.section.sql", "omnesis-md": "nav.section.omnesisMd", "background-jobs": "nav.section.backgroundJobs",
  config: "nav.section.config", "host-tailscale": "nav.section.hostTailscale", mcp: "nav.section.mcp",
  "own-address": "nav.section.ownAddress", lab: "nav.section.lab", overview: "nav.section.overview",
  models: "settings.tab.models",
};
const sectionLabel = (value) => {
  if (SECTION_KEYS[value]) return t(SECTION_KEYS[value]);
  return value?.replaceAll("-", " ").replace(/^./, (s) => s.toUpperCase());
};

/** A destination's name does not depend on transient query/filter state. */
export function routeLabel(route, conversationTitle) {
  const page = t(LABEL_KEYS[route.view] ?? "nav.label.search");
  if (route.view === "agent" && route.convoId) return conversationTitle || t("nav.route.conversation");
  if (route.view === "people" && route.personId) return t("nav.route.person");
  if (route.view === "sources" && route.addSource) return t("nav.route.addSource");
  if (route.view === "recordings" && route.recordingId) return t("nav.route.recording");
  if (route.view === "privacy" && route.directTab) return t("nav.route.directAudit");
  if (route.view === "privacy" && (route.approvalId || route.conversationId)) return t("nav.route.reviewAudit");
  if (route.view === "settings" || route.view === "debug") {
    const section = sectionLabel(route.tab);
    const detail = route.view === "settings" && route.accessApprovalHook
      ? "Approval hook"
      : route.view === "debug" && route.tab === "brain"
      ? t(brainLabels[resolveSection(route.cognitionTab)])
      : capabilityTitle(route.modelsSection) ?? sectionLabel(route.modelsSection);
    return [detail, section, page].filter(Boolean).join(" · ");
  }
  if (route.view === "tasks" && route.taskView) return t("nav.route.tasksSection", { section: sectionLabel(route.taskView) });
  return page;
}

/** Route identity deliberately excludes queries, filters and canonical rewrites. */
export function routeDestination(route) {
  const keys = ["view", "tab", "id", "personId", "sourceId", "convoId", "taskView", "modelsSection", "addSource", "sourceType", "recordingId", "deviceAction",
    "approvalId", "conversationId", "taskId", "directTab", "directSessionId", "accessAuthorizationId",
    "accessLevelId", "accessNewLevel", "accessConnect", "accessApprovalHook", "policyId", "watchApprovalId", "watchId", "watchFiringId",
    "cognitionTab", "cognitionId", "calendarId", "watchDebugId", "watchDebugSeq"];
  return JSON.stringify(keys.map((key) => route[key] ?? null));
}
