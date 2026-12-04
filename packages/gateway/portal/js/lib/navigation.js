// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Only intercept an ordinary activation; browser shortcuts keep their meaning. */
export function isPlainNavigation(event) {
  const target = event.currentTarget?.getAttribute?.("target") ?? event.currentTarget?.target;
  const targetName = typeof target === "string" ? target : target?.baseVal ?? "";
  return !event.defaultPrevented && (event.button == null || event.button === 0)
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    && (!targetName || targetName === "_self")
    && !event.currentTarget?.hasAttribute?.("download");
}

const LABELS = {
  agent: "Ask", search: "Search", document: "Document", people: "People",
  sources: "Sources", "source-recent": "Recent source activity", capture: "Tell Omnesis",
  tasks: "Tasks", watches: "Watches", recordings: "Recordings", privacy: "Audit", debug: "Debug", settings: "Settings",
  "browser-find": "Authorize browser search", "browser-notes": "Authorize browser notes",
};
const SECTIONS = {
  sql: "SQL", "omnesis-md": "OMNESIS.md", "background-jobs": "Background jobs",
  config: "Config", "host-tailscale": "Tailscale on this computer", mcp: "MCP server",
  "own-address": "Your own domain", lab: "Omnesis Lab", overview: "Overview",
};
const sectionLabel = (value) => SECTIONS[value] ?? value?.replaceAll("-", " ").replace(/^./, (s) => s.toUpperCase());

/** A destination's name does not depend on transient query/filter state. */
export function routeLabel(route, conversationTitle) {
  const page = LABELS[route.view] ?? "Search";
  if (route.view === "agent" && route.convoId) return conversationTitle || "Conversation";
  if (route.view === "people" && route.personId) return "Person · People";
  if (route.view === "sources" && route.addSource) return "Add source · Sources";
  if (route.view === "recordings" && route.recordingId) return "Recording · Recordings";
  if (route.view === "privacy" && route.directTab) return "Direct · Audit";
  if (route.view === "privacy" && (route.approvalId || route.conversationId)) return "Review · Audit";
  if (route.view === "settings" || route.view === "debug") {
    const section = sectionLabel(route.tab);
    const detail = route.view === "settings" && route.accessApprovalHook
      ? "Approval hook"
      : route.view === "debug" && route.tab === "brain"
      ? sectionLabel(route.cognitionTab === "overview" ? "runs" : route.cognitionTab)
      : sectionLabel(route.modelsSection);
    return [detail, section, page].filter(Boolean).join(" · ");
  }
  if (route.view === "tasks" && route.taskView) return `${sectionLabel(route.taskView)} · Tasks`;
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
