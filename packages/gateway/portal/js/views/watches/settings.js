// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch's Delivery tab: where its firings go, with the chooser that changes
 * it, and what each one tells the agent — each a labelled row an owner scans
 * down rather than a paragraph they read through. What the agent is asked to
 * do and how often the watch is expected to fire are on the Instructions &
 * approvals tab, and the watch's definition on its Technical tab. Managing the
 * watch (pausing, revoking, removing) lives in the page header, and a decision
 * the watch waits on sits at the top of the page; neither is repeated here.
 */

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { routeTestSummary, watchRouteSummary, watchRouteText } from "./delivery.js";
import { WatchHookPanel } from "./watch-hook.js";

/** One labelled setting. */
export function SettingRow({ label, children, class: className = "" }) {
  return html`<div class=${`watch-setting-row ${className}`.trim()}>
    <div class="watch-setting-label">${label}</div>
    <div class="watch-setting-value">${children}</div>
  </div>`;
}

/**
 * The referents a wake hands over with its instruction, as name and value: an
 * instruction is prose an owner reads, a referent a value they check against
 * the thing it points at. Nothing when there are none, which is most watches.
 */
export function WatchWakeBindings({ bindings }) {
  if (!bindings || bindings.length === 0) return null;
  return html`<div class="watch-wake-bindings">
    <p class="watch-setting-detail">${t("watches.settings.bindings")}</p>
    <dl class="watch-pane-rows is-mono">
      ${bindings.map(
        ([name, referent]) => html`<div key=${name}>
          <dt>${name}</dt>
          <dd>${referent}</dd>
        </div>`,
      )}
    </dl>
  </div>`;
}

/**
 * What happens to a firing while the app is not connected, for a route that
 * waits for it: an open push stream. A closed one's own sentence says so.
 */
export function watchRouteOfflineText(route, app = null) {
  if (route?.kind !== "stream" || !route.open) return null;
  return t("content.watches.delivery.whileDisconnected", { app: app ?? t("content.watches.delivery.theApp") });
}

/**
 * Where a connected app's watch sends its firings now, with Send test for a
 * webhook route and the chooser that changes the destination.
 */
function RouteValue({ watchId, delivery, onTest, testing, test, testError, app = null, onHookChanged }) {
  const summary = watchRouteSummary(delivery.route, app);
  const result = routeTestSummary(test);
  const canTest = onTest && (delivery.route?.kind === "webhook" || delivery.route?.kind === "hook");
  const offline = watchRouteOfflineText(delivery.route, app);
  return html`<p class=${`watch-setting-state ${summary.tone}`}>
      <span class="watch-setting-dot" aria-hidden="true"></span>${summary.label}
    </p>
    <p class="watch-setting-detail">${watchRouteText(delivery.route)}</p>
    ${offline ? html`<p class="watch-setting-detail">${offline}</p>` : null}
    ${canTest
      ? html`<div class="watch-setting-actions">
          <button type="button" class="btn-secondary" disabled=${testing} onClick=${onTest}>
            ${testing ? t("watches.settings.testing") : t("watches.settings.test")}
          </button>
          ${result ? html`<span class=${`privacy-item-status ${result.tone}`} role="status">${result.text}</span>` : null}
          ${testError ? html`<span class="privacy-item-status error" role="alert">${testError}</span>` : null}
        </div>`
      : null}
    <${WatchHookPanel} watchId=${watchId} app=${app} onChanged=${onHookChanged} />`;
}

export function WatchSettingsView({
  watch,
  pushDelivery,
  disclosure = null,
  agentName = null,
  onHookChanged = () => {},
  onTestRoute = null,
  routeTesting = false,
  routeTest = null,
  routeTestError = null,
  app = null,
}) {
  const delivery = watch.delivery ?? null;

  return html`<div class="watch-settings">
    <section class="watch-settings-group" aria-labelledby="watch-settings-delivery">
      <h2 id="watch-settings-delivery">${t("watches.settings.delivery")}</h2>
      <${SettingRow} label=${t("watches.settings.goesTo")}>
        ${delivery
          ? html`<${RouteValue} watchId=${watch.id} delivery=${delivery} onTest=${onTestRoute} testing=${routeTesting}
              test=${routeTest} testError=${routeTestError} app=${app} onHookChanged=${onHookChanged} />`
          : html`<p>${pushDelivery.text}</p>
              ${!disclosure ? html`<${WatchWakeBindings} bindings=${pushDelivery.bindings} />` : null}
              ${!pushDelivery.delivers
                ? html`<p class="watch-setting-detail">${t("watches.settings.deliveryOff")} <code>${`omnesis watch deliver ${watch.name}`}</code></p>`
                : null}`}
      <//>
      ${disclosure
        ? html`<${SettingRow} label=${t("watches.settings.agentLearns")}>
            <p>${t("watches.settings.agentLearnsText", { agent: agentName ?? disclosure.integrationName ?? t("watches.settings.theAgent") })}</p>
            <${WatchWakeBindings} bindings=${pushDelivery.bindings} />
          <//>`
        : null}
    </section>
  </div>`;
}
