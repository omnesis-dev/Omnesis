// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { navigate } from "../lib/router.js";
import { t } from "../lib/i18n.js";

const brain = (key, labelKey) => ({ key: `brain/${key}`, get label() { return t(labelKey); }, feature: "brain", experimental: true });
const GROUPS = [
  {
    key: "brain",
    get label() { return t("debug.nav.groupBrain"); },
    items: [
      brain("knowledge", "debug.nav.itemKnowledge"),
      { key: "calendar", get label() { return t("debug.nav.itemCalendar"); } },
      brain("runs", "debug.nav.itemRuns"),
      brain("observations", "debug.nav.itemObservations"),
      brain("interest", "debug.nav.itemInterest"),
      brain("maintenance", "debug.nav.itemMaintenance"),
      brain("bootstrap", "debug.nav.itemBootstrap"),
      brain("calibration", "debug.nav.itemCalibration"),
      brain("notes", "debug.nav.itemNotes"),
    ],
  },
  {
    key: "system",
    get label() { return t("debug.nav.groupSystem"); },
    items: [
      { key: "doctor", get label() { return t("debug.nav.itemDoctor"); } },
      { key: "metrics", get label() { return t("debug.nav.itemMetrics"); } },
      { key: "background-jobs", get label() { return t("debug.nav.itemJobs"); } },
      { key: "watch", get label() { return t("debug.nav.itemWatch"); }, feature: "watches", experimental: true },
    ],
  },
  {
    key: "data",
    get label() { return t("debug.nav.groupData"); },
    items: [
      { key: "data", get label() { return t("debug.nav.itemTables"); } },
      { key: "sql", get label() { return t("debug.nav.itemSql"); } },
      { key: "graph", get label() { return t("debug.nav.itemGraph"); } },
    ],
  },
];

export function debugNavigation(experimental, tab, cognitionTab, lab = { brain: experimental, watches: experimental }) {
  const groups = GROUPS.map((group) => ({
    ...group,
    label: group.key === "brain" && !(experimental && lab.brain) ? t("debug.nav.itemCalendar") : group.label,
    items: group.items.filter((item) => !item.experimental || (experimental && lab[item.feature] === true)),
  })).filter((group) => group.items.length);
  const requested = cognitionTab === "memory" ? "notes" : cognitionTab === "loops" ? "knowledge" : cognitionTab === "scheduled" ? "runs" : cognitionTab || "runs";
  const section = GROUPS.some((group) =>
    group.items.some((item) => item.key === `brain/${requested}`),
  )
    ? requested
    : "runs";
  const key = tab === "brain" ? `brain/${section}` : tab;
  const active =
    groups.find((group) => group.items.some((item) => item.key === key)) ??
    groups.find((group) => group.key === "data");
  return { groups, active, key };
}

function routeLink(event, key, currentKey) {
  if ((event.button != null && event.button !== 0) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  event.preventDefault();
  if (key !== currentKey) navigate(`/portal/debug/${key}`);
}

export function DebugNavigation({ experimental, tab, routeTab = tab, cognitionTab, lab }) {
  const { groups, active, key } = debugNavigation(experimental, tab, cognitionTab, lab);
  const currentKey = routeTab === tab ? key : null;
  return html`<header class="debug-navigation">
    <div class="debug-navigation-top">
      <a class="debug-navigation-home" href="/portal/debug" onClick=${(e) => routeLink(e, "data", currentKey)}
        >${t("debug.nav.home")}</a
      >
      <nav aria-label=${t("debug.nav.areasAria")} class="debug-area-links">
        ${groups.map(
          (group) =>
            html`<a
              key=${group.key}
              class=${group.key === active.key ? "is-active" : ""}
              aria-current=${group.key === active.key ? "true" : undefined}
              href=${`/portal/debug/${group.items[0].key}`}
              onClick=${(e) => routeLink(e, group.items[0].key, currentKey)}
              >${group.label}</a
            >`,
        )}
      </nav>
    </div>
    <nav aria-label=${t("debug.nav.viewsAria", { label: active.label })} class="debug-section-links">
      ${active.items.map(
        (item) =>
          html`<a
            key=${item.key}
            class=${key === item.key ? "is-active" : ""}
            aria-current=${key === item.key ? "page" : undefined}
            href=${`/portal/debug/${item.key}`}
            onClick=${(e) => routeLink(e, item.key, currentKey)}
            >${item.label}</a
          >`,
      )}
    </nav>
  </header>`;
}
