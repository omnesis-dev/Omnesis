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
import { useLayoutEffect, useRef } from "preact/hooks";
import { navigate } from "../lib/router.js";
import { lazy } from "../lib/lazy.js";
import { WarningTriangle } from "../components/model-health.js";
import { AttentionIcon } from "../components/attention-icon.js";
import { settingsTabAttention } from "../lib/attention.js";
import { TabBar } from "../components/tab-bar.js";
import { SUPPORTED_LOCALES, localeName, t } from "../lib/i18n.js";
import {
  settingsTabs,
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
const AccessApprovalHookPage = lazy(() => import("./access/approval-hook-entry.js").then((m) => m.AccessApprovalHookPage));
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
  accessApprovalHook,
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
  locale = "en",
  localePreference = "auto",
  onLocaleChange,
  onLogout,
} = {}) {
  const shell = useRef(null);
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

  const accessTask = activeTab === "access" && Boolean(accessNewLevel || accessLevelId);
  useLayoutEffect(() => {
    if (!accessTask) return;
    const active = shell.current?.querySelector(".config-tab.active");
    const tabs = active?.parentElement;
    if (!tabs?.getBoundingClientRect || !active?.getBoundingClientRect) return;
    const reveal = () => {
      const item = active.getBoundingClientRect(),
        bounds = tabs.getBoundingClientRect();
      if (item.left < bounds.left + 8) tabs.scrollLeft += item.left - bounds.left - 8;
      else if (item.right > bounds.right - 8) tabs.scrollLeft += item.right - bounds.right + 8;
    };
    reveal();
    const Observer = globalThis.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(reveal);
    observer.observe(tabs);
    return () => observer.disconnect();
  }, [accessTask, activeTab]);

  // Page changes push history; route navigation preserves editor leave guards.
  const switchTab = (next) => {
    const pageOpen = Boolean(
      parent
        || modelsSection
        || policyId
        || accessLevelId
        || accessNewLevel
        || accessAuthorizationId
        || accessConnect
        || accessApprovalHook,
    );
    if (next === activeTab && !pageOpen) return;
    navigate(`/portal/settings/${next}`);
  };

  return html`
    <div
      ref=${shell}
      class=${`settings-view${accessTask ? " settings-view--access-task" : ""}`}
    >
      <div class="settings-header">
        <div>
          <h1 class="settings-title">${t("settings.title")}</h1>
          <p class="settings-sub">
            ${t("settings.subtitle")}
          </p>
        </div>
        <div class="settings-actions">
          <label class="settings-theme-control">${t("settings.language")}
            <select value=${localePreference} onChange=${(event) => onLocaleChange?.(event.target.value)} aria-label=${t("settings.language")} data-locale=${locale}>
              <option value="auto" selected=${localePreference === "auto"}>${t("settings.language.auto")} (${localeName(locale)})</option>
              ${SUPPORTED_LOCALES.map((value) => html`<option value=${value} selected=${localePreference === value}>${localeName(value)}</option>`)}
            </select>
          </label>
          <label class="settings-theme-control">${t("settings.appearance")}
            <select value=${themePreference} onChange=${(event) => onThemeChange?.(event.target.value)} aria-label=${t("settings.appearance")}>
              ${["system", "light", "dark"].map((value) => html`<option value=${value} selected=${themePreference === value}>${t(`settings.appearance.${value}`)}</option>`)}
            </select>
          </label>
          <button type="button" class="btn-secondary settings-logout-btn" onClick=${onLogout}>
            ${t("settings.logout")}
          </button>
        </div>
      </div>
      <${TabBar}
        revealActive
        label=${t("settings.sectionsLabel")}
        style="margin-bottom:16px;"
        active=${activeTab}
        onSelect=${switchTab}
        tabs=${settingsTabs({ experimental, brain: lab.brain, labAvailable, tailscaleEmbed }).map((item) => {
          if (item.key === "models" && modelHealth?.warnings?.length) {
            return { ...item, href: `/portal/settings/${item.key}`, label: html`${item.label} <${WarningTriangle} label=${t("shell.attention.models")} />` };
          }
          if (item.key === "storage" && storagePressure && storagePressure.state !== "normal") {
            return { ...item, href: `/portal/settings/${item.key}`, label: html`${item.label} <${WarningTriangle} label=${t("shell.attention.storage")} />` };
          }
          const waiting = settingsTabAttention(item.key, attention);
          return waiting ? { ...item, href: `/portal/settings/${item.key}`, label: html`${item.label} <${AttentionIcon} label=${waiting} />` } : { ...item, href: `/portal/settings/${item.key}` };
        })}
      />
      ${activeTab === "lab" && html`<${LabView} onChange=${onLabChange} />`}
      ${activeTab === "config" && html`<${ConfigView} />`}
      ${activeTab === "storage" && html`<${StorageView} onChange=${onStorageRefresh} />`}
      ${activeTab === "omnesis-md" && html`<${OmnesisMdView} />`}
      ${activeTab === "models" && html`<${ModelsView} section=${modelsSection ?? null} onModelsRefresh=${onModelsRefresh} />`}
      ${parent && html`<button type="button" class="doc-back access-page-back remote-access-back" onClick=${() => switchTab(parent)}>${t("settings.backConnectivity")}</button>`}
      ${page === "account" && html`<${RelayView} part="account" />`}
      ${page === "relay" && html`<${RelayView} part="relay" />`}
      ${page === "host-tailscale" && html`<${HostTailscaleView} />`}
      ${page === "own-address" && html`<${OwnAddressView} />`}
      ${page === "mcp" && html`<${McpView} />`}
      ${page === "tailscale" && html`<${TailscaleView} />`}
      ${page === "connectivity" && html`<${RemoteAccessView} tailscaleEmbed=${tailscaleEmbed} />`}
      ${activeTab === "sweeps" && html`<${SweepsView} />`}
      ${activeTab === "access" && accessApprovalHook && html`<${AccessApprovalHookPage} />`}
      ${activeTab === "access" && !accessApprovalHook && html`<${AccessView}
        authorizationId=${accessAuthorizationId ?? null}
        levelId=${accessLevelId ?? null}
        newLevel=${accessNewLevel ?? false}
        connectOpen=${accessConnect ?? false}
        completeInPortal=${completeAccessInPortal ?? false}
        tailscaleEmbed=${tailscaleEmbed}
        offerWatches=${lab.watches === true}
      />`}
      ${activeTab === "policies" && html`<${PoliciesView} policyId=${policyId ?? null} />`}
      ${activeTab === "devices" && html`<${DevicesView} pairKindRequest=${pair ?? null} focusDeviceId=${device ?? null} deviceActionRequest=${deviceAction ?? null} tailscaleEmbed=${tailscaleEmbed} />`}
    </div>
  `;
}
