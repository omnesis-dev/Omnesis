// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where a connected app's watch sends its firings, and what became of the
 * latest ones: sent, received, handled by an agent, or given up on. The owner
 * can send a test through the route from here, and give the watch a hook of
 * its own that takes its firings before any other route.
 *
 * Only a watch a connected app keeps has this section; the gateway sends
 * `delivery: null` for every other watch.
 */

import { html } from "htm/preact";

import { t } from "../../lib/i18n.js";
import { navigate } from "../../lib/router.js";
import { subscriptionFiringHref } from "./vocabulary.js";
import { formatPrivacyDate } from "../shared/privacy-vocabulary.js";
import { WatchHookPanel } from "./watch-hook.js";
import { WatchInstructionsPanel } from "./watch-instructions.js";

/** One sentence naming where a watch's firings go. */
export function watchRouteText(route) {
  if (route?.kind === "watch_hook") {
    const name = route.format === "claude_task"
      ? t("content.watches.delivery.watchHookClaudeTask")
      : t("content.watches.delivery.watchHookWebhook", { host: route.host });
    return route.suspended
      ? t("content.watches.delivery.watchHookSuspended", { name })
      : t("content.watches.delivery.watchHookActive", { name });
  }
  if (route?.kind === "webhook") {
    return route.suspended
      ? t("content.watches.delivery.webhookSuspended", { host: route.host })
      : t("content.watches.delivery.webhookActive", { host: route.host });
  }
  if (route?.kind === "stream") {
    return route.open
      ? t("content.watches.delivery.streamOpen")
      : t("content.watches.delivery.streamClosed");
  }
  if (route?.kind === "hook") {
    return route.suspended
      ? t("content.watches.delivery.hookSuspended", { host: route.host })
      : t("content.watches.delivery.hookActive", { host: route.host });
  }
  return t("content.watches.delivery.noRoute");
}

/** The chip for one firing's delivery state; a state this build does not know reads as unknown. */
export function firingStateChip(state) {
  switch (state) {
    case "sending": return { label: t("content.watches.delivery.stateSending"), tone: "muted" };
    case "delivered": return { label: t("content.watches.delivery.stateDelivered"), tone: "warning" };
    case "handled": return { label: t("content.watches.delivery.stateHandled"), tone: "success" };
    case "gave_up": return { label: t("content.watches.delivery.stateGaveUp"), tone: "error" };
    case "no_route": return { label: t("content.watches.delivery.stateNoRoute"), tone: "error" };
    case "untracked": return { label: t("content.watches.delivery.stateUntracked"), tone: "muted" };
    default: return { label: t("content.watches.delivery.stateUnknown"), tone: "muted" };
  }
}

/** What a firing's state means, said in full for the chip's title. */
export function firingStateDetail(firing) {
  switch (firing?.state) {
    case "handled":
      return t("content.watches.delivery.detailHandled", { date: formatPrivacyDate(firing.handledAt) });
    case "delivered":
      return firing.ownerToldAt
        ? t("content.watches.delivery.detailDeliveredTold")
        : t("content.watches.delivery.detailDelivered");
    case "gave_up":
      return firing.ownerToldAt
        ? t("content.watches.delivery.detailGaveUpTold")
        : t("content.watches.delivery.detailGaveUp");
    case "no_route":
      return firing.ownerToldAt ? t("content.watches.delivery.detailNoRouteTold") : t("content.watches.delivery.detailNoRoute");
    case "untracked":
      return t("content.watches.delivery.detailUntracked");
    case "sending":
      return t("content.watches.delivery.detailSending");
    default:
      return t("content.watches.delivery.detailUnknown");
  }
}

/** What a Send test came back with, as one line. */
export function routeTestSummary(test) {
  if (!test) return null;
  const results = test.results ?? [];
  const routed = test.route?.kind === "webhook" || test.route?.kind === "hook";
  if (!routed || results.length === 0) {
    return { tone: "error", text: t("content.watches.delivery.testNoRoute") };
  }
  const failed = results.filter((result) => !result.delivered);
  if (failed.length === 0) {
    const noun = test.route.kind === "hook" ? t("content.watches.delivery.nounHook") : t("content.watches.delivery.nounWebhook");
    return {
      tone: "success",
      text: results.length === 1
        ? t("content.watches.delivery.testAcceptedOne", { noun, host: results[0].host })
        : t("content.watches.delivery.testAcceptedMany", { count: results.length }),
    };
  }
  return {
    tone: "error",
    text: failed
      .map((result) => t("content.watches.delivery.testRejected", { host: result.host, reason: result.failure ? `: ${result.failure}` : "" }))
      .join(" · "),
  };
}

function openInPlace(event, href) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  navigate(href);
}

export function WatchDeliverySection({
  watchId = null,
  delivery,
  onTest = null,
  testing = false,
  test = null,
  testError = null,
  onHookChanged = () => {},
}) {
  if (!delivery) return null;
  const summary = routeTestSummary(test);
  const firings = delivery.firings ?? [];
  // A watch's own hook has its Send test in its panel below, which also tries
  // a suspended hook.
  const canTest = onTest && (delivery.route?.kind === "webhook" || delivery.route?.kind === "hook");
  return html`<section class="privacy-section watch-delivery">
    <header class="privacy-section-head"><h2>${t("content.watches.delivery.heading")}</h2></header>
    <p class="privacy-subscription-exact">${watchRouteText(delivery.route)}</p>
    ${canTest
      ? html`<div class="watch-delivery-test">
          <button type="button" class="btn-secondary" disabled=${testing} onClick=${onTest}>
            ${testing ? t("content.watches.delivery.sendingTest") : t("content.watches.delivery.sendTest")}
          </button>
          ${summary
            ? html`<span class=${`privacy-item-status ${summary.tone}`} role="status">${summary.text}</span>`
            : null}
          ${testError ? html`<span class="privacy-item-status error" role="alert">${testError}</span>` : null}
        </div>`
      : null}
    ${watchId ? html`<${WatchHookPanel} watchId=${watchId} onChanged=${onHookChanged} />` : null}
    ${watchId ? html`<${WatchInstructionsPanel} watchId=${watchId} />` : null}
    ${firings.length > 0
      ? html`<ul class="watch-delivery-firings">
          ${firings.map((firing) => {
            const chip = firingStateChip(firing.state);
            const href = subscriptionFiringHref(firing.subscriptionId, firing.firingId);
            return html`<li key=${firing.firingId}>
              <a class="watch-link" href=${href} onClick=${(event) => openInPlace(event, href)}>
                ${formatPrivacyDate(firing.firedAt)}
              </a>
              <span class=${`privacy-item-status ${chip.tone}`} title=${firingStateDetail(firing)}>
                ${chip.label}
              </span>
            </li>`;
          })}
        </ul>`
      : html`<p class="privacy-empty">${t("content.watches.delivery.noFirings")}</p>`}
  </section>`;
}
