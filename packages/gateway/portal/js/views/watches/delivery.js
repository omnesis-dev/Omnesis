// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where a connected app's watch sends its firings, and what became of the
 * latest ones: sent, received, handled by an agent, or given up on. The owner
 * can send a test through the route from here.
 *
 * Only a watch a connected app keeps has this section; the gateway sends
 * `delivery: null` for every other watch.
 */

import { html } from "htm/preact";

import { navigate } from "../../lib/router.js";
import { subscriptionFiringHref } from "./vocabulary.js";
import { formatPrivacyDate } from "../shared/privacy-vocabulary.js";

/** One sentence naming where a watch's firings go. */
export function watchRouteText(route) {
  if (route?.kind === "webhook") {
    return route.suspended
      ? `Firings go to the webhook at ${route.host}. It is suspended after a day of failed deliveries, until the app subscribes again.`
      : `Firings go to the webhook at ${route.host}.`;
  }
  return "Nothing receives this watch's firings. The app has not subscribed to them, so Omnesis tells you each time it fires.";
}

const FIRING_STATES = {
  sending: { label: "Sending", tone: "muted" },
  delivered: { label: "Delivered", tone: "warning" },
  handled: { label: "Handled", tone: "success" },
  gave_up: { label: "Not delivered", tone: "error" },
  no_route: { label: "Nowhere to go", tone: "error" },
};

/** The chip for one firing's delivery state. */
export function firingStateChip(state) {
  return FIRING_STATES[state] ?? FIRING_STATES.sending;
}

/** What a firing's state means, said in full for the chip's title. */
export function firingStateDetail(firing) {
  switch (firing?.state) {
    case "handled":
      return `An agent asked Omnesis about it ${formatPrivacyDate(firing.handledAt)}.`;
    case "delivered":
      return firing.followedUpAt
        ? "Received, but no agent asked Omnesis about it within 30 minutes, so you were told."
        : "Received; no agent has asked Omnesis about it yet.";
    case "gave_up":
      return "Every try to deliver it failed, so you were told.";
    case "no_route":
      return "Nothing received it, so you were told.";
    default:
      return "Omnesis is still trying to deliver it.";
  }
}

/** What a Send test came back with, as one line. */
export function routeTestSummary(test) {
  if (!test) return null;
  if (test.route?.kind !== "webhook" || test.results.length === 0) {
    return { tone: "error", text: "Nothing was sent: this watch has no working route." };
  }
  const failed = test.results.filter((result) => !result.delivered);
  if (failed.length === 0) {
    return {
      tone: "success",
      text: test.results.length === 1
        ? `The webhook at ${test.results[0].host} accepted the test.`
        : `All ${test.results.length} webhooks accepted the test.`,
    };
  }
  return {
    tone: "error",
    text: failed
      .map((result) => `${result.host} did not accept it${result.failure ? `: ${result.failure}` : ""}`)
      .join(" · "),
  };
}

function openInPlace(event, href) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  navigate(href);
}

export function WatchDeliverySection({ delivery, onTest = null, testing = false, test = null, testError = null }) {
  if (!delivery) return null;
  const summary = routeTestSummary(test);
  const canTest = onTest && delivery.route?.kind === "webhook";
  return html`<section class="privacy-section watch-delivery">
    <header class="privacy-section-head"><h2>Delivery</h2></header>
    <p class="privacy-subscription-exact">${watchRouteText(delivery.route)}</p>
    ${canTest
      ? html`<div class="watch-delivery-test">
          <button type="button" class="btn-secondary" disabled=${testing} onClick=${onTest}>
            ${testing ? "Sending test…" : "Send test"}
          </button>
          ${summary
            ? html`<span class=${`privacy-item-status ${summary.tone}`} role="status">${summary.text}</span>`
            : null}
          ${testError ? html`<span class="privacy-item-status error" role="alert">${testError}</span>` : null}
        </div>`
      : null}
    ${delivery.firings.length > 0
      ? html`<ul class="watch-delivery-firings">
          ${delivery.firings.map((firing) => {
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
      : html`<p class="privacy-empty">No firings yet.</p>`}
  </section>`;
}
