// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where a connected app's watch sends its firings, and what became of the
 * latest ones: sent, received, handled by an agent, or given up on — the
 * words Delivery settings and each firing's row use.
 *
 * Only a watch a connected app keeps has a delivery block; the gateway sends
 * `delivery: null` for every other watch.
 */

import { formatPrivacyTimeOfDay } from "../shared/privacy-vocabulary.js";
import { t } from "../../lib/i18n.js";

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
  if (route?.kind === "poll") return t("content.watches.delivery.poll");
  return t("content.watches.delivery.noRoute");
}

/**
 * When a session of the app that reads a push stream was last connected, as
 * the route the wording reads carries it; null when the gateway does not say.
 */
export function routeLastOpenAt(route) {
  return Number.isFinite(route?.lastConnectedAt) ? route.lastConnectedAt : null;
}

/**
 * A watch's route now, in the shape the wording reads. The gateway reports
 * when a session of a push stream's app was last connected beside the route
 * (`delivery.lastConnectedAt`), not on it, so it is carried onto the route
 * here. Null for a watch without a delivery block.
 */
export function watchDeliveryRoute(delivery) {
  const route = delivery?.route ?? null;
  if (route?.kind !== "stream" || !Number.isFinite(delivery.lastConnectedAt)) return route;
  return { ...route, lastConnectedAt: delivery.lastConnectedAt };
}

/**
 * Compact route state for the watch page's header, in the app's own name when
 * the page knows it ("Waiting for Claude Code"), so the header and each
 * firing's row say the same thing.
 */
export function watchRouteSummary(route, app = null) {
  const name = app ?? t("content.watches.delivery.theApp");
  if (route?.suspended) return { label: t("content.watches.delivery.routeSuspended"), tone: "warning" };
  if (route?.kind === "stream") return route.open
    ? { label: t("content.watches.delivery.appConnected", { app: name }), tone: "success" }
    : { label: t("content.watches.delivery.waitingFor", { app: name }), tone: "warning" };
  if (route?.kind === "poll") return { label: t("content.watches.delivery.appChecks", { app: name }), tone: "success" };
  if (route?.kind === "watch_hook" || route?.kind === "webhook" || route?.kind === "hook") {
    return {
      label: route.host
        ? t("content.watches.delivery.deliversTo", { host: route.host })
        : t("content.watches.delivery.deliveryConfigured"),
      tone: "muted",
    };
  }
  return { label: t("content.watches.delivery.noDeliveryRoute"), tone: "warning" };
}

/**
 * What became of one firing, in the words the watch page's rows, its header
 * and the firing's own page all use.
 *
 * `delivery` is a firing's delivery record (`state`, `deliveredAt` — when the
 * app received it — `handledAt`, `ownerToldAt`); `route` is where the watch's
 * firings go now, which is what tells a firing still being sent to a closed
 * push stream ("Waiting for Claude Code") or waiting for an app that polls
 * from one in flight to a webhook.
 * `app` names the connected app; without it the sentence says "the app".
 *
 * Returns `{ label, tone, detail }`: the short status, its tone, and one
 * sentence saying what it means and what happens next.
 */
export function firingDeliveryStatus(delivery, { route = null, app = null } = {}) {
  const name = app ?? t("content.watches.delivery.theApp");
  switch (delivery?.state) {
    case "sending": {
      if (route?.kind === "stream" && !route.open) {
        const since = routeLastOpenAt(route);
        return {
          label: t("content.watches.delivery.waitingFor", { app: name }),
          tone: "warning",
          detail: since !== null
            ? t("content.watches.delivery.waitingSince", { app: name, time: formatPrivacyTimeOfDay(since) })
            : t("content.watches.delivery.waitingNoSession", { app: name }),
        };
      }
      if (route?.kind === "poll") {
        return {
          label: t("content.watches.delivery.waitingForCheck", { app: name }),
          tone: "muted",
          detail: t("content.watches.delivery.detailWaitingForCheck", { app: name }),
        };
      }
      return {
        label: t("content.watches.delivery.sendingTo", { app: name }),
        tone: "muted",
        detail: t("content.watches.delivery.detailSending"),
      };
    }
    case "delivered":
      return {
        label: Number.isFinite(delivery.deliveredAt)
          ? t("content.watches.delivery.receivedByAt", { app: name, time: formatPrivacyTimeOfDay(delivery.deliveredAt) })
          : t("content.watches.delivery.receivedBy", { app: name }),
        tone: "success",
        detail: delivery.ownerToldAt
          ? t("content.watches.delivery.detailDeliveredTold", { app: name })
          : t("content.watches.delivery.detailDelivered", { app: name }),
      };
    case "handled":
      return {
        label: Number.isFinite(delivery.handledAt)
          ? t("content.watches.delivery.handledByAt", { app: name, time: formatPrivacyTimeOfDay(delivery.handledAt) })
          : t("content.watches.delivery.handledBy", { app: name }),
        tone: "success",
        detail: Number.isFinite(delivery.deliveredAt)
          ? t("content.watches.delivery.detailHandled", { app: name, time: formatPrivacyTimeOfDay(delivery.deliveredAt) })
          : null,
      };
    case "gave_up":
      return {
        label: Number.isFinite(delivery.gaveUpAt)
          ? t("content.watches.delivery.gaveUpAt", { time: formatPrivacyTimeOfDay(delivery.gaveUpAt) })
          : t("content.watches.delivery.gaveUp"),
        tone: "error",
        detail: delivery.ownerToldAt
          ? t("content.watches.delivery.detailGaveUpTold")
          : t("content.watches.delivery.detailGaveUp"),
      };
    case "no_route":
      return {
        label: t("content.watches.delivery.stateNoRoute"),
        tone: "error",
        detail: delivery.ownerToldAt ? t("content.watches.delivery.detailNoRouteTold") : t("content.watches.delivery.detailNoRoute"),
      };
    case "untracked":
      return {
        label: t("content.watches.delivery.stateUntracked"),
        tone: "muted",
        detail: t("content.watches.delivery.detailUntracked"),
      };
    default:
      return {
        label: t("content.watches.delivery.stateUnknown"),
        tone: "muted",
        detail: t("content.watches.delivery.detailUnknown"),
      };
  }
}

/**
 * The route a firing's own delivery record names, in the shape the wording
 * reads: a push stream (the app's plugin) with whether a session is connected
 * and since when, or a webhook. Null when the record names no route.
 */
export function connectionDeliveryRoute(record) {
  if (record?.route === "plugin") {
    return {
      kind: "stream",
      open: record.streamOpen === true,
      lastConnectedAt: Number.isFinite(record.lastConnectedAt) ? record.lastConnectedAt : null,
    };
  }
  if (record?.route === "webhook") return { kind: "webhook" };
  return null;
}

/**
 * A runtime firing's receipt from the app it was sent to, as a delivery
 * record, when the gateway reports one (`delivery.received` on a firing sent
 * as an app event). Null otherwise: an older firing carries no receipt, and
 * its `delivered` count only says it was handed over.
 */
export function runtimeFiringDeliveryRecord(firing) {
  const received = firing?.delivery?.received;
  if (!received || typeof received.state !== "string") return null;
  return {
    state: received.state,
    deliveredAt: received.receivedAt ?? null,
    handledAt: received.askedAt ?? null,
    gaveUpAt: received.gaveUpAt ?? null,
  };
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
