// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Watches half of the Audit view: what connected agents did with watches.
 *
 * Three parts. The watch reviews come first: every watch an agent asked for,
 * with who decided it, each opening the same review spine an Answer exchange
 * gets. The webhooks agents registered follow, because they are the standing
 * state: where Omnesis will reach out when a watch fires. Below them is the
 * record, newest first, of each watch call an agent made and each webhook
 * Omnesis sent, with whether the agent's endpoint took it.
 *
 * Nothing here is corpus content: the gateway sends ids, outcomes and a
 * webhook's host, never its full address or what a watch saw. What an agent
 * asked about a firing is in the Answer tab, like any other question.
 */

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";

import { listWatchAgentActivity, listWatchAgentWebhooks } from "../../api.js";
import { LoadMore } from "../../components/load-more.js";
import { Loading } from "../../components/loading.js";
import { t } from "../../lib/i18n.js";
import { navigate } from "../../lib/router.js";
import { useCursorPage } from "../../lib/use-cursor-page.js";
import { CallerMark, externalAgentName, externalAgentNarrativeName } from "./shared.js";
import { WatchReviewList } from "./watch-review.js";
import { SubscriptionApprovalRoute } from "../watches/approval.js";
import {
  errorMessage,
  formatPrivacyDate,
  formatPrivacyDayHeading,
  formatPrivacyTimeOfDay,
  privacyDateTimeAttribute,
  privacyDayKey,
} from "../shared/privacy-vocabulary.js";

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
    default: return null;
  }
}

/** How a watch is named in a sentence: its label, else the agent's own condition. */
function watchName(watch) {
  const name = watch?.label || watch?.condition;
  return name ? `“${name}”` : null;
}

function watchLink(watchId) {
  return watchId ? { href: `/portal/watches/${encodeURIComponent(watchId)}`, label: t("access.audit.watches.openWatch") } : null;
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

/** What one activity row says: a sentence, an optional status chip, a detail line and a link. */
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
      link: item.watch ? watchLink(item.watch.watchId) : null,
    };
  }
  const name = watchName(item?.watch);
  const firingLink =
    item?.subscriptionId && item?.firingId
      ? {
          href: `/portal/watches/${encodeURIComponent(item.subscriptionId)}/firings/${encodeURIComponent(item.firingId)}`,
          label: t("access.audit.watches.openFiring"),
        }
      : null;
  if (item?.kind === "outcome") {
    if (item.outcome === "handled") {
      return {
        sentence: name ? t("access.audit.watches.askedNamedFiring", { agent, name }) : t("access.audit.watches.askedFiring", { agent }),
        chip: { label: t("access.audit.watches.chipHandled"), tone: "released" },
        detail: null,
        link: firingLink,
      };
    }
    return {
      sentence: name ? t("access.audit.watches.toldUnhandledNamed", { name }) : t("access.audit.watches.toldUnhandled"),
      chip: { label: t("access.audit.watches.chipNotHandled"), tone: "review" },
      detail: followUpReason(item.reason),
      link: firingLink,
    };
  }
  if (item?.kind === "unsent") {
    return {
      sentence: name
        ? t("access.audit.watches.unsentNamed", { name, agent })
        : t("access.audit.watches.unsentUnnamed", { agent }),
      chip: { label: t("access.audit.watches.chipNotSent"), tone: "failed" },
      detail: t("access.audit.watches.unsentDetail"),
      link: firingLink,
    };
  }
  const sentence =
    item?.deliveryKind === "terminated"
      ? t("access.audit.watches.toldWebhookEnded", { agent })
      : name
        ? t("access.audit.watches.toldNamedFired", { agent, name })
        : t("access.audit.watches.toldFired", { agent });
  const host = item?.webhookHost ? t("access.audit.watches.toHost", { host: item.webhookHost }) : null;
  const link = item?.deliveryKind === "terminated" ? null : firingLink;
  switch (item?.status) {
    case "delivered":
      return {
        sentence,
        chip: { label: t("access.audit.watches.chipDelivered"), tone: "released" },
        detail: [host, item.attempts > 1 ? t("access.audit.watches.afterAttempts", { attempts: item.attempts }) : null]
          .filter(Boolean)
          .join(" · "),
        link,
      };
    case "abandoned":
      return {
        sentence,
        chip: { label: t("access.audit.watches.chipNotDelivered"), tone: "failed" },
        detail: [host, item.lastError].filter(Boolean).join(" · "),
        link,
      };
    case "cancelled":
      return { sentence, chip: { label: t("access.audit.watches.chipWithdrawn"), tone: "unknown" }, detail: host, link };
    default:
      return {
        sentence,
        chip: { label: t("access.audit.watches.chipSending"), tone: "waiting" },
        detail: [host, item?.lastError ? t("access.audit.watches.lastTry", { error: item.lastError }) : null]
          .filter(Boolean)
          .join(" · "),
        link,
      };
  }
}

function webhookState(state) {
  switch (state) {
    case "active": return { label: t("access.audit.watches.webhookActive"), tone: "released" };
    case "suspended": return { label: t("access.audit.watches.webhookSuspended"), tone: "failed" };
    default: return { label: t("access.audit.watches.webhookEnded"), tone: "unknown" };
  }
}

function endedReasonLabel(reason) {
  switch (reason) {
    case "unsubscribed": return t("access.audit.watches.endedUnsubscribed");
    case "expired": return t("access.audit.watches.endedExpired");
    case "delivery failing": return t("access.audit.watches.endedDeliveryFailing");
    default: return reason;
  }
}

/** What one webhook row says beside its host. */
export function watchWebhookDisplay(webhook) {
  const chip = webhookState(webhook?.state);
  const facts = [externalAgentName(webhook?.connection)];
  if (webhook?.registeredBy === "owner") facts.push(t("access.audit.watches.ownerHookFact"));
  else if (webhook?.agent) facts.push(t("access.audit.watches.registeredByAgent", { agent: webhook.agent }));
  if (webhook?.state === "ended") {
    const reason = endedReasonLabel(webhook.endedReason);
    if (reason) facts.push(t("access.audit.watches.endedReasonFact", { reason }));
  } else {
    facts.push(
      webhook?.lastDeliveryAt
        ? t("access.audit.watches.lastDeliveryFact", { date: formatPrivacyDate(webhook.lastDeliveryAt) })
        : t("access.audit.watches.nothingDelivered"),
    );
    if (webhook?.lastError) facts.push(t("access.audit.watches.lastErrorFact", { error: webhook.lastError }));
    if (webhook?.expiresAt) facts.push(t("access.audit.watches.expiresFact", { date: formatPrivacyDate(webhook.expiresAt) }));
  }
  return { chip, facts };
}

function Chip({ chip }) {
  return chip
    ? html`<span class=${`privacy-chip privacy-chip--${chip.tone}`}>${chip.label}</span>`
    : null;
}

function WebhookRow({ webhook }) {
  const { chip, facts } = watchWebhookDisplay(webhook);
  return html`<div class="privacy-feed-row privacy-watch-audit-row">
    <span class="privacy-feed-main">
      <span class="privacy-feed-question">
        <span class="privacy-feed-asker"
          ><${CallerMark} caller=${webhook.connection} size=${14} class="privacy-feed-device" />${webhook.host ??
          t("access.audit.watches.unknownHost")}</span
        >
      </span>
      <span class="privacy-feed-meta">
        <${Chip} chip=${chip} />
        ${facts.map((fact) => html`<span>${fact}</span>`)}
      </span>
    </span>
    <time
      class="privacy-feed-time"
      datetime=${privacyDateTimeAttribute(webhook.createdAt)}
      title=${t("access.audit.watches.registeredTitle", { date: formatPrivacyDate(webhook.createdAt) })}
      >${formatPrivacyTimeOfDay(webhook.createdAt)}</time
    >
  </div>`;
}

function ActivityRow({ item }) {
  const { sentence, chip, detail, link } = watchActivityDisplay(item);
  return html`<div class="privacy-feed-row privacy-watch-audit-row">
    <span class="privacy-feed-main">
      <span class="privacy-feed-question">
        <span class="privacy-feed-asker"
          ><${CallerMark} caller=${item.connection} size=${14} class="privacy-feed-device" />${sentence}</span
        >
      </span>
      ${chip || detail || link
        ? html`<span class="privacy-feed-meta">
            <${Chip} chip=${chip} />
            ${detail ? html`<span>${detail}</span>` : null}
            ${link
              ? html`<a
                  href=${link.href}
                  onClick=${(event) => {
                    event.preventDefault();
                    navigate(link.href);
                  }}
                  >${link.label}</a
                >`
              : null}
          </span>`
        : null}
    </span>
    <time
      class="privacy-feed-time"
      datetime=${privacyDateTimeAttribute(item.at)}
      title=${formatPrivacyDate(item.at)}
      >${formatPrivacyTimeOfDay(item.at)}</time
    >
  </div>`;
}

function activityDays(items) {
  const days = [];
  for (const item of items) {
    const key = privacyDayKey(item.at);
    let day = days.at(-1);
    if (!day || day.key !== key) {
      day = { key, heading: formatPrivacyDayHeading(item.at), items: [] };
      days.push(day);
    }
    day.items.push(item);
  }
  return days;
}

function useWebhooks() {
  const [state, setState] = useState({ loading: true, error: null, webhooks: [] });
  useEffect(() => {
    let live = true;
    listWatchAgentWebhooks()
      .then((payload) => {
        if (live) setState({ loading: false, error: null, webhooks: payload?.webhooks ?? [] });
      })
      .catch((error) => {
        if (live) setState({ loading: false, error: errorMessage(error), webhooks: [] });
      });
    return () => {
      live = false;
    };
  }, []);
  return state;
}

export function WatchAuditPane() {
  const webhooks = useWebhooks();
  const activity = useCursorPage({
    resetKey: "watch-agent-activity",
    pageSize: 50,
    loadPage: ({ limit, cursor }) => listWatchAgentActivity({ limit, cursor }),
    itemKey: (item) => `${item.kind}:${item.id}`,
  });

  if (webhooks.loading || !activity.loaded) return html`<${Loading} label=${t("access.audit.watches.loadingActivity")} />`;
  return html`<div class="privacy-watch-audit">
    <${WatchReviewList} />
    <section>
      <h2 class="privacy-watch-audit-heading">${t("access.audit.watches.webhooksHeading")}</h2>
      ${webhooks.error
        ? html`<div class="privacy-banner error" role="alert">${t("access.audit.watches.webhooksLoadError", { error: webhooks.error })}</div>`
        : webhooks.webhooks.length === 0
          ? html`<p class="privacy-empty">${t("access.audit.watches.noWebhooks")}</p>`
          : webhooks.webhooks.map((webhook) => html`<${WebhookRow} key=${webhook.id} webhook=${webhook} />`)}
    </section>
    <section>
      <h2 class="privacy-watch-audit-heading">${t("access.audit.watches.activityHeading")}</h2>
      ${activity.error
        ? html`<div class="privacy-banner error" role="alert">${t("access.audit.watches.activityLoadError", { error: errorMessage(activity.error) })}</div>`
        : activity.items.length === 0
          ? html`<p class="privacy-empty">${t("access.audit.watches.noActivity")}</p>`
          : activityDays(activity.items).map(
              (day) => html`<section class="privacy-feed-day" key=${day.key}>
                <h3 class="privacy-feed-day-heading">${day.heading}</h3>
                ${day.items.map((item) => html`<${ActivityRow} key=${`${item.kind}:${item.id}`} item=${item} />`)}
              </section>`,
            )}
      <${LoadMore}
        hasMore=${activity.hasMore}
        loading=${activity.loadingMore}
        error=${activity.loadMoreError}
        onLoadMore=${activity.loadMore}
        label=${t("access.audit.watches.loadMoreActivity")}
      />
    </section>
  </div>`;
}

const WATCH_AUDIT_BACK = { href: "/portal/audit/watches", get label() { return t("access.audit.watches.backLabel"); } };

/** One watch review, opened from the Audit page; a decision taken here stays on it. */
export function WatchReviewRoute({ approvalId }) {
  return html`<${SubscriptionApprovalRoute}
    approvalId=${approvalId}
    back=${WATCH_AUDIT_BACK}
    pathAfterResolve=${() => null}
  />`;
}
