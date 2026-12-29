// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Watch audit rows and the standalone review route. The shared timeline combines calls, deliveries and outcomes with Answer and Direct activity. */

import { html } from "htm/preact";

import { plainNavigation } from "../../lib/navigation.js";
import { CallerMark, ExternalAgentGlyph, externalAgentNarrativeName } from "./shared.js";
import { watchFiringPageHref, watchPageHref } from "../../lib/watch-paths.js";
import { SubscriptionApprovalRoute } from "../watches/approval.js";
import {
  formatPrivacyDate,
  formatPrivacyTimeOfDay,
  privacyDateTimeAttribute,
  StatusMark,
} from "../shared/privacy-vocabulary.js";
import { t } from "../../lib/i18n.js";

function callLabel(method, ok) {
  switch (method) {
    case "create_watch": return t(ok ? "access.audit.watches.call.createOk" : "access.audit.watches.call.createFail");
    case "list_watches": return t(ok ? "access.audit.watches.call.listOk" : "access.audit.watches.call.listFail");
    case "get_watch": return t(ok ? "access.audit.watches.call.getOk" : "access.audit.watches.call.getFail");
    case "update_watch": return t(ok ? "access.audit.watches.call.updateOk" : "access.audit.watches.call.updateFail");
    case "delete_watch": return t(ok ? "access.audit.watches.call.deleteOk" : "access.audit.watches.call.deleteFail");
    case "test_watch_route": return t(ok ? "access.audit.watches.call.testRouteOk" : "access.audit.watches.call.testRouteFail");
    case "events/list": return t(ok ? "access.audit.watches.call.eventsListOk" : "access.audit.watches.call.eventsListFail");
    case "events/subscribe": return t(ok ? "access.audit.watches.call.subscribeOk" : "access.audit.watches.call.subscribeFail");
    case "events/unsubscribe": return t(ok ? "access.audit.watches.call.unsubscribeOk" : "access.audit.watches.call.unsubscribeFail");
    case "get_watch_ticket": return t(ok ? "access.audit.watches.call.ticketOk" : "access.audit.watches.call.ticketFail");
    case "check_watch_firings": return t(ok ? "access.audit.watches.call.checkOk" : "access.audit.watches.call.checkFail");
    default: return null;
  }
}

function callOutcome(outcome) {
  switch (outcome) {
    case "refused": return { label: t("access.audit.watches.outcomeRefused"), tone: "review" };
    case "failed": return { label: t("access.audit.watches.outcomeFailed"), tone: "failed" };
    case "timed_out": return { label: t("access.audit.watches.outcomeTimedOut"), tone: "failed" };
    case "cancelled": return { label: t("access.audit.watches.outcomeCancelled"), tone: "unknown" };
    default: return null;
  }
}

function followUpReason(reason) {
  switch (reason) {
    case "no_route": return t("access.audit.watches.followNoRoute");
    case "gave_up": return t("access.audit.watches.followGaveUp");
    case "unhandled": return t("access.audit.watches.followUnhandled");
    case "session_closed": return t("access.audit.watches.followSessionClosed");
    case "polling_stopped": return t("access.audit.watches.followPollingStopped");
    default: return null;
  }
}

/** The owner's decision on an instruction change, as the row says it. */
const DECISIONS = {
  instructions_approved: ["You approved", "new instructions for"],
  instructions_kept: ["You kept", "the current instructions for"],
};

/** How a watch is named in a sentence: its label, else the agent's own condition. */
function watchName(watch) {
  const name = watch?.label || watch?.condition;
  return name ? `“${name}”` : null;
}

/**
 * The watch one activity row is about, whichever field this kind of row
 * carries it in; null when the row names no watch.
 */
export function watchActivityWatchId(item) {
  const id = item?.watchId ?? item?.watch?.watchId ?? item?.subject?.watchId ?? null;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** Where a row about a watch opens: the watch's page under Watches. */
function watchHref(watchId) {
  return watchId ? watchPageHref(watchId) : null;
}

/** The action a call took, said with what it was about where the ledger recorded it. */
function callAction(item) {
  const ok = item.outcome === "ok";
  const subject = item.subject ?? {};
  const name = watchName(item.watch);
  switch (item.method) {
    case "create_watch":
      if (ok && subject.compiling) return t("access.audit.watches.compiling");
      return name ? t(ok ? "access.audit.watches.createNamedOk" : "access.audit.watches.createNamedFail", { name }) : null;
    case "update_watch": {
      const target = name ?? t("access.audit.watches.aWatch");
      if (subject.instructionsChange) {
        return t(ok ? "access.audit.watches.instructionsOk" : "access.audit.watches.instructionsFail", { target });
      }
      if (subject.paused === undefined) return null;
      if (subject.paused) return t(ok ? "access.audit.watches.pausedOk" : "access.audit.watches.pausedFail", { target });
      return t(ok ? "access.audit.watches.resumedOk" : "access.audit.watches.resumedFail", { target });
    }
    case "get_watch":
      return name ? t(ok ? "access.audit.watches.readNamedOk" : "access.audit.watches.readNamedFail", { name }) : null;
    case "events/subscribe": {
      const scope = subject.allWatches ? t("access.audit.watches.scopeAll") : name ? t("access.audit.watches.scopeNamed", { name }) : "";
      return t(ok ? "access.audit.watches.webhookSubOk" : "access.audit.watches.webhookSubFail", { scope });
    }
    case "events/unsubscribe": {
      const scope = subject.allWatches ? t("access.audit.watches.scopeAll") : name ? t("access.audit.watches.scopeNamed", { name }) : "";
      return t(ok ? "access.audit.watches.webhookUnsubOk" : "access.audit.watches.webhookUnsubFail", { scope });
    }
    default:
      return null;
  }
}

/** What one activity row says: a sentence, an optional status chip, a detail line, and where the row opens. */
export function watchActivityDisplay(item) {
  const agent = externalAgentNarrativeName(item?.connection);
  if (item?.kind === "call") {
    const action = callAction(item) ?? callLabel(item.method, item.outcome === "ok");
    // The ledger keeps a name it cannot store as written only as its digest.
    const unnamed = typeof item.method !== "string" || item.method.startsWith("sha256:");
    const gone = item.subject?.watchId && !item.watch && item.method !== "delete_watch";
    return {
      sentence: action
        ? t("access.audit.watches.agentWithAction", { agent, action })
        : unnamed
          ? t("access.audit.watches.agentMadeCall", { agent })
          : t("access.audit.watches.agentCalledMethod", { agent, method: item.method }),
      chip: callOutcome(item.outcome),
      detail:
        [item.webhookHost ? t("access.audit.watches.webhookOnHost", { host: item.webhookHost }) : null, gone ? t("access.audit.watches.watchGone") : null]
          .filter(Boolean)
          .join(" · ") || null,
      href: item.watch ? watchHref(item.watch.watchId) : null,
    };
  }
  const name = watchName(item?.watch);
  if (item?.kind === "decision") {
    const [verb, what] = DECISIONS[item.decision] ?? DECISIONS.instructions_kept;
    return {
      sentence: `${verb} ${what} ${name ?? "a watch"}, which ${agent} asked to change`,
      chip: null,
      detail: null,
      href: watchHref(item.watchId),
    };
  }
  // A firing opens under its watch; a row from before firings named their
  // watch opens by the record that authorised it, which the page resolves.
  const firingOwner = watchActivityWatchId(item) ?? item?.subscriptionId ?? null;
  const firingLink = firingOwner && item?.firingId ? watchFiringPageHref(firingOwner, item.firingId, item?.subscriptionId ?? null) : null;
  if (item?.kind === "outcome") {
    return {
      sentence: name ? t("access.audit.watches.toldUnhandledNamed", { name }) : t("access.audit.watches.toldUnhandled"),
      chip: { label: t("access.audit.watches.chipNotHandled"), tone: "review" },
      detail: followUpReason(item.reason),
      href: firingLink,
    };
  }
  if (item?.kind === "unsent") {
    return {
      sentence: name
        ? t("access.audit.watches.unsentNamed", { name, agent })
        : t("access.audit.watches.unsentUnnamed", { agent }),
      chip: { label: t("access.audit.watches.chipNotSent"), tone: "failed" },
      detail: t("access.audit.watches.unsentDetail"),
      href: firingLink,
    };
  }
  // A firing written to the app's own push stream: received once a connected
  // session took it, in the words the watch's page and the firing's page use.
  if (item?.kind === "delivery" && item.channel === "stream") {
    const sentence = name
      ? t("access.audit.watches.toldNamedFired", { agent, name })
      : t("access.audit.watches.toldFired", { agent });
    switch (item.status) {
      case "delivered":
        return { sentence, chip: { label: t("access.audit.watches.chipReceived"), tone: "released" }, detail: t("access.audit.watches.streamReceived"), href: firingLink };
      case "abandoned":
        return { sentence, chip: { label: t("access.audit.watches.chipNotDelivered"), tone: "failed" }, detail: t("access.audit.watches.streamAbandoned"), href: firingLink };
      default:
        return { sentence, chip: { label: t("access.audit.watches.chipWaiting"), tone: "waiting" }, detail: t("access.audit.watches.streamWaiting"), href: firingLink };
    }
  }
  const sentence =
    item?.deliveryKind === "terminated"
      ? t("access.audit.watches.toldWebhookEnded", { agent })
      : name
        ? t("access.audit.watches.toldNamedFired", { agent, name })
        : t("access.audit.watches.toldFired", { agent });
  const host = item?.webhookHost ? t("access.audit.watches.toHost", { host: item.webhookHost }) : null;
  const href = item?.deliveryKind === "terminated" ? null : firingLink;
  switch (item?.status) {
    case "delivered":
      return {
        sentence,
        chip: { label: t("access.audit.watches.chipDelivered"), tone: "released" },
        detail: [host, item.attempts > 1 ? t("access.audit.watches.afterAttempts", { attempts: item.attempts }) : null]
          .filter(Boolean)
          .join(" · "),
        href,
      };
    case "abandoned":
      return {
        sentence,
        chip: { label: t("access.audit.watches.chipNotDelivered"), tone: "failed" },
        detail: [host, item.lastError].filter(Boolean).join(" · "),
        href,
      };
    case "cancelled":
      return { sentence, chip: { label: t("access.audit.watches.chipWithdrawn"), tone: "unknown" }, detail: host, href };
    default:
      return {
        sentence,
        chip: { label: t("access.audit.watches.chipSending"), tone: "waiting" },
        detail: [host, item?.lastError ? t("access.audit.watches.lastTry", { error: item.lastError }) : null]
          .filter(Boolean)
          .join(" · "),
        href,
      };
  }
}

function Chip({ chip }) {
  return chip ? html`<${StatusMark} tone=${chip.tone} label=${chip.label} />` : null;
}

/**
 * One watch activity row. Like an answer row, the whole row is the link — to
 * the firing it is about, else the watch — with the chevron saying so. A row
 * about nothing that still exists stays plain text.
 */
export function ActivityRow({ item }) {
  const { sentence, chip, detail, href } = watchActivityDisplay(item);
  const body = html`
    <span class="privacy-feed-main">
      <span class="privacy-feed-question">
        <span class="privacy-feed-asker"
          ><${CallerMark} caller=${item.connection} size=${14} class="privacy-feed-device"
            fallback=${html`<span class="privacy-feed-device"><${ExternalAgentGlyph} /></span>`} />${sentence}</span
        >
      </span>
      ${chip || detail
        ? html`<span class="privacy-feed-meta">
            <${Chip} chip=${chip} />
            ${detail ? html`<span>${detail}</span>` : null}
          </span>`
        : null}
    </span>
    <time
      class="privacy-feed-time"
      datetime=${privacyDateTimeAttribute(item.at)}
      title=${formatPrivacyDate(item.at)}
      >${formatPrivacyTimeOfDay(item.at)}</time
    >`;
  if (!href) {
    return html`<div class="privacy-feed-row privacy-watch-audit-row">${body}<span class="privacy-row-chevron is-placeholder" aria-hidden="true"></span></div>`;
  }
  return html`<a
    class="privacy-feed-row privacy-watch-audit-row"
    href=${href}
    onClick=${plainNavigation(href)}
  >${body}<span class="privacy-row-chevron" aria-hidden="true">›</span></a>`;
}

const WATCH_AUDIT_BACK = { href: "/portal/audit/watches", label: "Watches" };

/** One watch review, opened from the Audit page; a decision taken here stays on it. */
export function WatchReviewRoute({ approvalId }) {
  return html`<${SubscriptionApprovalRoute}
    approvalId=${approvalId}
    back=${WATCH_AUDIT_BACK}
    pathAfterResolve=${() => null}
  />`;
}
