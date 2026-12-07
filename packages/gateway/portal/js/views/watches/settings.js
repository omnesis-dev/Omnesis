// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch's Delivery tab: where its firings go, what each one tells the agent,
 * and how often it is expected to fire — each a labelled row an owner scans
 * down rather than a paragraph they read through. What the agent is asked to
 * do is on the Instructions & approvals tab, and the watch's definition on its
 * Technical tab. Managing the watch (pausing, revoking, removing) lives in the
 * page header, and a decision the watch waits on sits at the top of the page;
 * neither is repeated here.
 */

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { routeTestSummary, watchRouteSummary, watchRouteText } from "./delivery.js";
import { WatchFiringEstimateBody, watchFiringEstimateText } from "./firing-estimate.js";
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

/** Where a connected app's watch sends its firings, with Send test for a webhook route. */
function RouteValue({ delivery, onTest, testing, test, testError, app = null }) {
  const summary = watchRouteSummary(delivery.route, app);
  const result = routeTestSummary(test);
  const canTest = onTest && (delivery.route?.kind === "webhook" || delivery.route?.kind === "hook");
  return html`<p class=${`watch-setting-state ${summary.tone}`}>
      <span class="watch-setting-dot" aria-hidden="true"></span>${summary.label}
    </p>
    <p class="watch-setting-detail">${watchRouteText(delivery.route)}</p>
    ${canTest
      ? html`<div class="watch-setting-actions">
          <button type="button" class="btn-secondary" disabled=${testing} onClick=${onTest}>
            ${testing ? t("watches.settings.testing") : t("watches.settings.test")}
          </button>
          ${result ? html`<span class=${`privacy-item-status ${result.tone}`} role="status">${result.text}</span>` : null}
          ${testError ? html`<span class="privacy-item-status error" role="alert">${testError}</span>` : null}
        </div>`
      : null}`;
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
  const estimateText = delivery ? watchFiringEstimateText(delivery.firingEstimate) : null;

  return html`<div class="watch-settings">
    <section class="watch-settings-group" aria-labelledby="watch-settings-delivery">
      <h2 id="watch-settings-delivery">${t("watches.settings.delivery")}</h2>
      <${SettingRow} label=${t("watches.settings.goesTo")}>
        ${delivery
          ? html`<${RouteValue} delivery=${delivery} onTest=${onTestRoute} testing=${routeTesting}
              test=${routeTest} testError=${routeTestError} app=${app} />`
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
      ${delivery
        ? html`<${SettingRow} label=${t("watches.settings.ownAddress")}>
            <${WatchHookPanel} watchId=${watch.id} onChanged=${onHookChanged} />
          <//>`
        : null}
      ${estimateText
        ? html`<${SettingRow} label=${t("watches.settings.howOften")}>
            <${WatchFiringEstimateBody} estimate=${delivery.firingEstimate} watchId=${watch.id} />
          <//>`
        : null}
    </section>
  </div>`;
}
