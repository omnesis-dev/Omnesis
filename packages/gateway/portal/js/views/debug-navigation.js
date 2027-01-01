// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { useEffect, useRef } from "preact/hooks";
import { brainLabels, resolveSection } from "../lib/brain-sections.js";
import { navigate } from "../lib/router.js";

const brain = (key) => ({ key: `brain/${key}`, labelKey: brainLabels[key], feature: "brain", experimental: true });
const GROUPS = [
  {
    key: "brain",
    labelKey: "brain.navigation.brain",
    items: [
      brain("overview"),
      brain("context"),
      brain("knowledge"),
      brain("questions"),
      brain("review"),
      { key: "calendar", labelKey: "brain.navigation.timeline" },
      brain("runs"),
      brain("observations"),
      brain("interest"),
      brain("maintenance"),
      brain("bootstrap"),
      brain("calibration"),
      brain("notes"),
    ],
  },
  {
    key: "system",
    labelKey: "brain.navigation.system",
    items: [
      { key: "doctor", labelKey: "brain.navigation.health" },
      { key: "metrics", labelKey: "brain.navigation.metrics" },
      { key: "background-jobs", labelKey: "brain.navigation.gatewayJobs" },
      { key: "watch", labelKey: "brain.navigation.watch", feature: "watches", experimental: true },
    ],
  },
  {
    key: "data",
    labelKey: "brain.navigation.dataTools",
    items: [
      { key: "data", labelKey: "brain.navigation.tables" },
      { key: "sql", labelKey: "brain.navigation.sql" },
      { key: "graph", labelKey: "brain.navigation.documentGraph" },
    ],
  },
];

const TOP_LEVEL_TABS = [
  { key: "doctor", labelKey: "brain.navigation.health" },
  { key: "metrics", labelKey: "brain.navigation.metrics" },
  { key: "background-jobs", labelKey: "brain.navigation.jobs" },
  { key: "watch", labelKey: "brain.navigation.watch" },
  { key: "data", labelKey: "brain.navigation.tables" },
  { key: "sql", labelKey: "brain.navigation.sql" },
  { key: "graph", labelKey: "brain.navigation.graph" },
];

const BRAIN_VIEW_GROUPS = [
  { labelKey: "brain.navigation.activity", keys: ["brain/overview", "brain/context", "brain/runs", "calendar"] },
  { labelKey: "brain.navigation.knowledge", keys: ["brain/knowledge", "brain/questions", "brain/review", "brain/maintenance", "brain/bootstrap"] },
  { labelKey: "brain.navigation.learning", keys: ["brain/observations", "brain/interest", "brain/calibration", "brain/notes"] },
];

export function debugNavigation(experimental, tab, cognitionTab, lab = { brain: experimental, watches: experimental }) {
  const groups = GROUPS.map((group) => ({
    ...group,
    label: group.key === "brain" && !(experimental && lab.brain) ? t("brain.navigation.timeline") : t(group.labelKey),
    items: group.items.filter((item) => !item.experimental || (experimental && lab[item.feature] === true)).map((item) => ({ ...item, label: t(item.labelKey) })),
  })).filter((group) => group.items.length);
  const section = resolveSection(cognitionTab);
  const key = tab === "brain" ? `brain/${section}` : tab;
  const active =
    groups.find((group) => group.items.some((item) => item.key === key)) ??
    groups.find((group) => group.key === "data");
  const available = new Set(groups.flatMap((group) => group.items.map((item) => item.key)));
  const brainEnabled = experimental && lab.brain === true;
  const tabs = [
    ...TOP_LEVEL_TABS.filter((item) => available.has(item.key)),
    brainEnabled ? { key: "brain", labelKey: "brain.navigation.brain", target: "brain/overview" } : { key: "calendar", labelKey: "brain.navigation.timeline" },
  ].map((item) => ({ ...item, label: t(item.labelKey) }));
  return { groups, active, key, tabs };
}

function ordinaryClick(event) {
  return !event.defaultPrevented && (event.button == null || event.button === 0) &&
    !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

// Detail links and overview shortcuts share the mounted Debug workspace.
// Leave links with their own click handling and browser shortcuts alone.
export function followDebugLink(event) {
  if (!ordinaryClick(event)) return;
  const link = event.target.closest?.("a[href]");
  if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
  const href = link.getAttribute("href");
  if (!href?.startsWith("/portal/debug/") || href.includes("#")) return;
  event.preventDefault();
  navigate(href);
}

export function DebugNavigation({ experimental, tab, routeTab = tab, cognitionTab, lab = { brain: experimental, watches: experimental }, status }) {
  const { active, key, tabs } = debugNavigation(experimental, tab, cognitionTab, lab);
  const currentKey = routeTab === tab ? key : null;
  const tabsRef = useRef(null);
  const directoryRef = useRef(null);
  const summaryRef = useRef(null);
  const label = t("brain.navigation.brain");
  const current = active.items.find((item) => item.key === key) ?? active.items[0];
  const brainVisible = active.key === "brain" && experimental && lab.brain === true;
  const activeTabKey = brainVisible ? "brain" : key;
  const viewGroups = (brainVisible
    ? BRAIN_VIEW_GROUPS
    : [{ label: null, keys: active.items.map((item) => item.key) }]
  ).map((group) => ({
    label: group.labelKey ? t(group.labelKey) : null,
    items: group.keys.map((itemKey) => active.items.find((item) => item.key === itemKey)).filter(Boolean),
  }));

  useEffect(() => {
    tabsRef.current?.querySelector(".config-tab.active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTabKey]);
  useEffect(() => {
    const outside = (event) => {
      const directory = directoryRef.current;
      if (directory?.open && !directory.contains(event.target)) directory.open = false;
    };
    const escape = (event) => {
      if (event.key !== "Escape" || !directoryRef.current?.open) return;
      event.preventDefault();
      event.stopPropagation();
      directoryRef.current.open = false;
      summaryRef.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  useEffect(() => { if (directoryRef.current) directoryRef.current.open = false; }, [key, routeTab]);

  function follow(event, nextKey) {
    if (!ordinaryClick(event)) return;
    event.preventDefault();
    const directory = directoryRef.current;
    if (directory?.open) {
      directory.open = false;
      // A reused page leaves its focus inside a disclosure that is now closed.
      summaryRef.current?.focus();
    }
    if (nextKey !== currentKey) navigate(`/portal/debug/${nextKey}`);
  }

  return html`<header class="debug-navigation">
    <nav ref=${tabsRef} aria-label=${t("brain.navigation.areas")} class="config-tabs debug-area-tabs">
      ${tabs.map((item) => html`<a key=${item.key}
        class=${`config-tab${item.key === activeTabKey ? " active" : ""}`}
        aria-current=${item.key === activeTabKey ? (item.key === "brain" ? "true" : "page") : undefined}
        href=${`/portal/debug/${item.target ?? item.key}`}
        onClick=${(event) => follow(event, item.target ?? item.key)}>${item.label}</a>`)}
    </nav>
    ${brainVisible && html`<div class="debug-context-bar">
      <p class="debug-location" aria-label=${t("brain.navigation.location")}>
        ${label !== current.label && html`<a href="/portal/debug/brain/overview" onClick=${(event) => follow(event, "brain/overview")}>${label}</a><span aria-hidden="true">/</span>`}
        <strong>${current.label}</strong>
      </p>
      ${status}
      <details ref=${directoryRef} class=${`debug-directory${brainVisible ? " debug-directory--brain" : ""}`}>
        <summary ref=${summaryRef}>${t("brain.navigation.browse", { area: label })}<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg></summary>
        <nav class="debug-directory-panel" aria-label=${t("brain.navigation.views", { area: active.label })}>
          ${viewGroups.map((group) => html`<div key=${group.label ?? active.key} class="debug-directory-group">
            ${group.label && html`<h2>${group.label}</h2>`}
            ${group.items.map((item) => html`<a key=${item.key} class=${key === item.key ? "is-active" : ""}
              aria-current=${key === item.key ? "page" : undefined}
              href=${`/portal/debug/${item.key}`}
              onClick=${(event) => follow(event, item.key)}>${item.label}</a>`)}
          </div>`)}
        </nav>
      </details>
    </div>`}
    ${brainVisible && html`<nav class="brain-shortcuts" aria-label=${t("brain.navigation.brain")}>
      ${viewGroups.map((group) => html`<div key=${group.label}>${group.items.map((item) => html`<a key=${item.key}
        href=${`/portal/debug/${item.key}`} aria-current=${item.key === key ? "page" : undefined}
        onClick=${(event) => follow(event, item.key)}>${item.label}</a>`)}</div>`)}
    </nav>`}
  </header>`;
}
