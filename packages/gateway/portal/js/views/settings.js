// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Settings view — everything that configures this gateway, on one page with
// tabs: the config file itself, Lab opt-ins, the standing instructions its agent runs under,
// the models that power its capabilities, the scheduled sweeps it makes over
// the corpus (experimental only), delegated agent access, the privacy policies
// that access is reviewed under, and the devices allowed to operate it.
//
// The tabs are lazy: opening Settings pulls in only the tab on screen, so the
// Models tab's model catalog and the Devices tab's QR/pairing machinery stay
// off the critical path until they're actually asked for.

import { html } from "htm/preact";
import { navigate } from "../lib/router.js";
import { lazy } from "../lib/lazy.js";
import { WarningTriangle } from "../components/model-health.js";
import { AttentionIcon } from "../components/attention-icon.js";
import { settingsTabAttention } from "../lib/attention.js";
import { TabBar } from "../components/tab-bar.js";
import {
  settingsGroups,
  settingsTabAvailable,
  settingsTabParent,
  DEFAULT_SETTINGS_TAB,
  SETTINGS_TAB_KEYS,
  EXPERIMENTAL_SETTINGS_TABS,
} from "../lib/settings-tabs.js";

const LabView = lazy(() => import("./lab.js").then((m) => m.LabView));
const StorageView = lazy(() => import("./storage.js").then((m) => m.StorageView));
const ConfigView = lazy(() => import("./config.js").then((m) => m.ConfigView));
const OmnesisMdView = lazy(() => import("./omnesis-md.js").then((m) => m.OmnesisMdView));
const ModelsView = lazy(() => import("./models.js").then((m) => m.ModelsView));
const AccessView = lazy(() => import("./access.js").then((m) => m.AccessView));
const PoliciesView = lazy(() => import("./policies.js").then((m) => m.PoliciesView));
const DevicesView = lazy(() => import("./devices.js").then((m) => m.DevicesView));
const RelayView = lazy(() => import("./relay.js").then((m) => m.RelayView));
const TailscaleView = lazy(() => import("./tailscale.js").then((m) => m.TailscaleView));
const HostTailscaleView = lazy(() => import("./remote-access/own-pages.js").then((m) => m.HostTailscaleView));
const OwnAddressView = lazy(() => import("./remote-access/own-pages.js").then((m) => m.OwnAddressView));
const McpView = lazy(() => import("./remote-access/own-pages.js").then((m) => m.McpView));
const RemoteAccessView = lazy(() => import("./remote-access.js").then((m) => m.RemoteAccessView));
const SweepsView = lazy(() => import("./sweeps.js").then((m) => m.SweepsView));

export function SettingsView({
  tab,
  modelsSection,
  modelHealth,
  storagePressure,
  onStorageRefresh,
  onModelsRefresh,
  onLabChange,
  accessAuthorizationId,
  accessLevelId,
  accessNewLevel,
  accessConnect,
  pair,
  device,
  deviceAction,
  policyId,
  completeAccessInPortal,
  experimental = false,
  lab = { brain: experimental },
  labAvailable = false,
  tailscaleEmbed = false,
  // What waits for the owner's decision (`useAttention`), marked on the Devices and Access tabs.
  attention = null,
  themePreference = "system",
  onThemeChange,
  onLogout,
} = {}) {
  // The URL is the single source of truth for which tab is open — no mirrored
  // local state to drift out of sync — so a link into a specific tab (the
  // sidebar item, an agent error's "Configure the agent" link, a bookmark)
  // lands where it points.
  const requested = SETTINGS_TAB_KEYS.includes(tab) ? tab : DEFAULT_SETTINGS_TAB;
  // A link into a disabled feature lands on the default tab.
  const page =
    (!experimental && EXPERIMENTAL_SETTINGS_TABS.includes(requested)) || (requested === "sweeps" && !lab.brain) || (requested === "lab" && !labAvailable) || !settingsTabAvailable(requested, { tailscaleEmbed })
      ? DEFAULT_SETTINGS_TAB
      : requested;
  // A detail page (the Omnesis account, the Tailscale device) shows its parent tab as current.
  const parent = settingsTabParent(page);
  const activeTab = parent ?? page;
  const groups = settingsGroups({ experimental, brain: lab.brain, labAvailable, tailscaleEmbed });

  // Substantial page changes push history; editor leave guards run in navigate.
  const switchTab = (next) => {
    const pageOpen = Boolean(
      parent
        || modelsSection
        || policyId
        || accessLevelId
        || accessNewLevel
        || accessAuthorizationId
        || accessConnect,
    );
    if (next === activeTab && !pageOpen) return;
    navigate(`/portal/settings/${next}`);
  };

  return html`
    <div class="settings-view">
      <div class="settings-header">
        <div>
          <h1 class="settings-title">Settings</h1>
          <p class="settings-sub">
            Manage your agent, data, and connections.
          </p>
        </div>
        <div class="settings-actions">
          <label class="settings-theme-control">Appearance
            <select value=${themePreference} onChange=${(event) => onThemeChange?.(event.target.value)} aria-label="Appearance">
              ${["system", "light", "dark"].map((value) => html`<option value=${value} selected=${themePreference === value}>${value[0].toUpperCase() + value.slice(1)}</option>`)}
            </select>
          </label>
          <button type="button" class="btn-secondary settings-logout-btn" onClick=${onLogout}>
            Logout
          </button>
        </div>
      </div>
      <div class="settings-workspace">
      <label class="settings-mobile-navigation">Settings page
        <select value=${activeTab} onChange=${(event) => switchTab(event.target.value)}>
          ${groups.map((group) => html`<optgroup label=${group.label}>${group.tabs.map((item) => html`<option value=${item.key} selected=${activeTab === item.key}>${item.label}</option>`)}</optgroup>`)}
        </select>
      </label>
      <aside class="settings-navigation" aria-label="Settings navigation">
        ${groups.map((group) => html`
          <div class="settings-nav-group">
            <h2>${group.label}</h2>
            <${TabBar} label=${group.label} active=${activeTab} onSelect=${switchTab}
              tabs=${group.tabs.map((item) => {
                const link = { ...item, href: `/portal/settings/${item.key}` };
                if (item.key === "models" && modelHealth?.warnings?.length) {
                  return { ...link, label: html`${item.label} <${WarningTriangle} label="Models need attention" />` };
                }
                if (item.key === "storage" && storagePressure && storagePressure.state !== "normal") {
                  return { ...link, label: html`${item.label} <${WarningTriangle} label="Storage needs attention" />` };
                }
                const waiting = settingsTabAttention(item.key, attention);
                return waiting ? { ...link, label: html`${item.label} <${AttentionIcon} label=${waiting} />` } : link;
              })} />
          </div>
        `)}
      </aside>
      <div class="settings-content">
      ${page === "overview" && html`<${SettingsOverview} modelHealth=${modelHealth} storagePressure=${storagePressure} attention=${attention} />`}
      ${activeTab === "lab" && html`<${LabView} onChange=${onLabChange} />`}
      ${activeTab === "config" && html`<${ConfigView} />`}
      ${activeTab === "storage" && html`<${StorageView} onChange=${onStorageRefresh} />`}
      ${activeTab === "omnesis-md" && html`<${OmnesisMdView} />`}
      ${activeTab === "models" && html`<${ModelsView} section=${modelsSection ?? null} onModelsRefresh=${onModelsRefresh} />`}
      ${parent && html`<button type="button" class="doc-back access-page-back remote-access-back" onClick=${() => switchTab(parent)}>← Connectivity</button>`}
      ${page === "account" && html`<${RelayView} part="account" />`}
      ${page === "relay" && html`<${RelayView} part="relay" />`}
      ${page === "host-tailscale" && html`<${HostTailscaleView} />`}
      ${page === "own-address" && html`<${OwnAddressView} />`}
      ${page === "mcp" && html`<${McpView} />`}
      ${page === "tailscale" && html`<${TailscaleView} />`}
      ${page === "connectivity" && html`<${RemoteAccessView} tailscaleEmbed=${tailscaleEmbed} />`}
      ${activeTab === "sweeps" && html`<${SweepsView} />`}
      ${activeTab === "access" && html`<${AccessView}
        authorizationId=${accessAuthorizationId ?? null}
        levelId=${accessLevelId ?? null}
        newLevel=${accessNewLevel ?? false}
        connectOpen=${accessConnect ?? false}
        completeInPortal=${completeAccessInPortal ?? false}
        tailscaleEmbed=${tailscaleEmbed}
      />`}
      ${activeTab === "policies" && html`<${PoliciesView} policyId=${policyId ?? null} />`}
      ${activeTab === "devices" && html`<${DevicesView} pairKindRequest=${pair ?? null} focusDeviceId=${device ?? null} deviceActionRequest=${deviceAction ?? null} tailscaleEmbed=${tailscaleEmbed} />`}
      </div>
      </div>
    </div>
  `;
}

function SettingsOverview({ modelHealth, storagePressure, attention }) {
  const groups = [
    { title: "Your agent", description: "Choose how Omnesis responds and which models power it.", links: [
      ["omnesis-md", "Standing instructions", "Guide your agent in plain language."],
      ["models", "Models", modelHealth?.warnings?.length ? "Model assignments need attention." : "Assign models for chat, search, and processing."],
    ] },
    { title: "Your data", description: "Manage storage and how answers are reviewed before release.", links: [
      ["storage", "Storage", storagePressure && storagePressure.state !== "normal" ? "Storage needs attention." : "Review usage and retention."],
      ["policies", "Privacy policies", "Set the rules for privacy-reviewed answers."],
    ] },
    { title: "Connect to Omnesis", description: "Manage who can connect and how they reach this gateway.", links: [
      ["devices", "Devices", attention?.devices?.count ? `${attention.devices.count} waiting for your approval.` : "Pair and manage your devices."],
      ["access", "Agent access", attention?.access?.count ? `${attention.access.count} waiting for your approval.` : "Grant agents access to your data."],
      ["connectivity", "Connectivity", "Manage gateway addresses and remote connections."],
    ] },
  ];
  return html`<div class="settings-overview">
    <h2>Your settings</h2>
    <p class="settings-overview-intro">Start with a task. Every setting is available in the navigation.</p>
    ${groups.map((group) => html`<section class="settings-task-group">
      <div><h3>${group.title}</h3><p>${group.description}</p></div>
      <div class="settings-task-links">${group.links.map(([key, label, description]) => html`
        <a href=${`/portal/settings/${key}`} class="settings-task-link"><strong>${label}</strong><span>${description}</span></a>
      `)}</div>
    </section>`)}
    <p class="settings-advanced-link">Need a specific field? <a href="/portal/settings/config">Search advanced config</a>.</p>
  </div>`;
}
