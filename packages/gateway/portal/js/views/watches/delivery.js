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

import { navigate } from "../../lib/router.js";
import { subscriptionFiringHref } from "./vocabulary.js";
import { formatPrivacyDate } from "../shared/privacy-vocabulary.js";
import { WatchHookPanel } from "./watch-hook.js";
import { WatchInstructionsPanel } from "./watch-instructions.js";

/** One sentence naming where a watch's firings go. */
export function watchRouteText(route) {
  if (route?.kind === "watch_hook") {
    const name = route.format === "claude_task" ? "this watch's Claude task" : `this watch's webhook at ${route.host}`;
    return route.suspended
      ? `Firings go to ${name}. It is suspended after a day of failed deliveries, until you save it again below.`
      : `Firings go to ${name}, before any other route.`;
  }
  if (route?.kind === "webhook") {
    return route.suspended
      ? `Firings go to the webhook at ${route.host}. It is suspended after a day of failed deliveries, until the app subscribes again.`
      : `Firings go to the webhook at ${route.host}.`;
  }
  if (route?.kind === "stream") {
    return route.open
      ? "Firings go to the app's push stream, which is open now."
      : "Firings go to the app's push stream. It is closed now, so firings wait until the app reconnects, and Omnesis tells you about one that waits 10 minutes.";
  }
  if (route?.kind === "hook") {
    return route.suspended
      ? `Firings go to the connection's hook at ${route.host}. It is suspended after a day of failed deliveries, until you save it again in Settings → Access.`
      : `Firings go to the connection's hook at ${route.host}, set in Settings → Access.`;
  }
  return "Nothing receives this watch's firings. The app has not subscribed to them, so Omnesis tells you each time it fires.";
}

const FIRING_STATES = {
  sending: { label: "Sending", tone: "muted" },
  delivered: { label: "Delivered", tone: "warning" },
  handled: { label: "Handled", tone: "success" },
  gave_up: { label: "Not delivered", tone: "error" },
  no_route: { label: "Nowhere to go", tone: "error" },
  untracked: { label: "Not tracked", tone: "muted" },
};

const UNKNOWN_STATE = { label: "Unknown", tone: "muted" };

/** The chip for one firing's delivery state; a state this build does not know reads as unknown. */
export function firingStateChip(state) {
  return FIRING_STATES[state] ?? UNKNOWN_STATE;
}

/** What a firing's state means, said in full for the chip's title. */
export function firingStateDetail(firing) {
  switch (firing?.state) {
    case "handled":
      return `An agent asked Omnesis about it ${formatPrivacyDate(firing.handledAt)}.`;
    case "delivered":
      return firing.ownerToldAt
        ? "Received, but no agent asked Omnesis about it within 30 minutes, so you were told."
        : "Received; no agent has asked Omnesis about it yet.";
    case "gave_up":
      return firing.ownerToldAt
        ? "Every try to deliver it failed, so you were told."
        : "Every try to deliver it failed.";
    case "no_route":
      return firing.ownerToldAt ? "Nothing received it, so you were told." : "Nothing received it.";
    case "untracked":
      return "It fired before Omnesis recorded what became of firings.";
    case "sending":
      return "Omnesis is still trying to deliver it.";
    default:
      return "This gateway reported a state this page can't read.";
  }
}

/** What a Send test came back with, as one line. */
export function routeTestSummary(test) {
  if (!test) return null;
  const results = test.results ?? [];
  const routed = test.route?.kind === "webhook" || test.route?.kind === "hook";
  if (!routed || results.length === 0) {
    return { tone: "error", text: "Nothing was sent: this watch has no working route." };
  }
  const failed = results.filter((result) => !result.delivered);
  if (failed.length === 0) {
    return {
      tone: "success",
      text: results.length === 1
        ? `${test.route.kind === "hook" ? "The hook" : "The webhook"} at ${results[0].host} accepted the test.`
        : `All ${results.length} webhooks accepted the test.`,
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
      : html`<p class="privacy-empty">No firings yet.</p>`}
  </section>`;
}
