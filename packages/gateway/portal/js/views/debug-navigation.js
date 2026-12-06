// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useRef } from "preact/hooks";
import { navigate } from "../lib/router.js";

const brain = (key, label) => ({ key: `brain/${key}`, label, feature: "brain", experimental: true });
const GROUPS = [
  {
    key: "brain",
    label: "Brain",
    items: [
      brain("overview", "Overview"),
      brain("knowledge", "Library"),
      { key: "calendar", label: "Timeline" },
      brain("runs", "Agent runs"),
      brain("observations", "Observations"),
      brain("interest", "Interest"),
      brain("maintenance", "Maintenance"),
      brain("bootstrap", "Discovery"),
      brain("calibration", "Confidence & feedback"),
      brain("notes", "Behavioral notes"),
    ],
  },
  {
    key: "system",
    label: "System",
    items: [
      { key: "doctor", label: "Health" },
      { key: "metrics", label: "Metrics" },
      { key: "background-jobs", label: "Gateway jobs" },
      { key: "watch", label: "Watch runtime", feature: "watches", experimental: true },
    ],
  },
  {
    key: "data",
    label: "Data tools",
    items: [
      { key: "data", label: "Tables" },
      { key: "sql", label: "SQL" },
      { key: "graph", label: "Document graph" },
    ],
  },
];

const TOP_LEVEL_TABS = [
  { key: "doctor", label: "Health" },
  { key: "metrics", label: "Metrics" },
  { key: "background-jobs", label: "Jobs" },
  { key: "watch", label: "Watch runtime" },
  { key: "data", label: "Tables" },
  { key: "sql", label: "SQL" },
  { key: "graph", label: "Graph" },
];

const BRAIN_VIEW_GROUPS = [
  { label: "Activity", keys: ["brain/overview", "brain/runs", "calendar"] },
  { label: "Knowledge", keys: ["brain/knowledge", "brain/maintenance", "brain/bootstrap"] },
  { label: "Learning", keys: ["brain/observations", "brain/interest", "brain/calibration", "brain/notes"] },
];

export function debugNavigation(experimental, tab, cognitionTab, lab = { brain: experimental, watches: experimental }) {
  const groups = GROUPS.map((group) => ({
    ...group,
    label: group.key === "brain" && !(experimental && lab.brain) ? "Timeline" : group.label,
    items: group.items.filter((item) => !item.experimental || (experimental && lab[item.feature] === true)),
  })).filter((group) => group.items.length);
  const requested = cognitionTab === "memory" ? "notes" : cognitionTab === "loops" ? "knowledge" : cognitionTab === "scheduled" ? "runs" : cognitionTab || "overview";
  const section = GROUPS.some((group) =>
    group.items.some((item) => item.key === `brain/${requested}`),
  )
    ? requested
    : "overview";
  const key = tab === "brain" ? `brain/${section}` : tab;
  const active =
    groups.find((group) => group.items.some((item) => item.key === key)) ??
    groups.find((group) => group.key === "data");
  const available = new Set(groups.flatMap((group) => group.items.map((item) => item.key)));
  const brainEnabled = experimental && lab.brain === true;
  const tabs = [
    ...TOP_LEVEL_TABS.filter((item) => available.has(item.key)),
    brainEnabled ? { key: "brain", label: "Brain", target: "brain/overview" } : { key: "calendar", label: "Timeline" },
  ];
  return { groups, active, key, tabs };
}

function ordinaryClick(event) {
  return !event.defaultPrevented && (event.button == null || event.button === 0) &&
    !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function DebugNavigation({ experimental, tab, routeTab = tab, cognitionTab, lab = { brain: experimental, watches: experimental }, status }) {
  const { active, key, tabs } = debugNavigation(experimental, tab, cognitionTab, lab);
  const currentKey = routeTab === tab ? key : null;
  const tabsRef = useRef(null);
  const directoryRef = useRef(null);
  const summaryRef = useRef(null);
  const label = "Brain";
  const current = active.items.find((item) => item.key === key) ?? active.items[0];
  const brainVisible = active.key === "brain" && experimental && lab.brain === true;
  const activeTabKey = brainVisible ? "brain" : key;
  const viewGroups = (brainVisible
    ? BRAIN_VIEW_GROUPS
    : [{ label: null, keys: active.items.map((item) => item.key) }]
  ).map((group) => ({
    label: group.label,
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
    <nav ref=${tabsRef} aria-label="Debug areas" class="config-tabs debug-area-tabs">
      ${tabs.map((item) => html`<a key=${item.key}
        class=${`config-tab${item.key === activeTabKey ? " active" : ""}`}
        aria-current=${item.key === activeTabKey ? "true" : undefined}
        href=${`/portal/debug/${item.target ?? item.key}`}
        onClick=${(event) => follow(event, item.target ?? item.key)}>${item.label}</a>`)}
    </nav>
    ${brainVisible && html`<div class="debug-context-bar">
      <p class="debug-location" aria-label="Current debug location">
        ${label !== current.label && html`<span>${label}</span><span aria-hidden="true">/</span>`}
        <strong>${current.label}</strong>
      </p>
      ${status}
      <details ref=${directoryRef} class=${`debug-directory${brainVisible ? " debug-directory--brain" : ""}`}>
        <summary ref=${summaryRef}>Browse ${label}<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg></summary>
        <nav class="debug-directory-panel" aria-label=${`${active.label} views`}>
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
  </header>`;
}
