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

/** What each call did, and how to say it when the call did not go through. */
const CALL_LABELS = {
  create_watch: ["created a watch", "tried to create a watch"],
  list_watches: ["listed its watches", "tried to list its watches"],
  get_watch: ["read a watch", "tried to read a watch"],
  update_watch: ["paused or resumed a watch", "tried to pause or resume a watch"],
  delete_watch: ["deleted a watch", "tried to delete a watch"],
  test_watch_route: ["sent a test of a watch's route", "tried to send a test of a watch's route"],
  "events/list": ["listed the events it can subscribe to", "tried to list the events it can subscribe to"],
  "events/subscribe": ["registered a webhook", "tried to register a webhook"],
  "events/unsubscribe": ["removed a webhook", "tried to remove a webhook"],
};

const CALL_OUTCOMES = {
  refused: { label: "Refused", tone: "review" },
  failed: { label: "Failed", tone: "failed" },
  timed_out: { label: "Timed out", tone: "failed" },
  cancelled: { label: "Cancelled", tone: "unknown" },
};

/** Why the owner was told about a firing no agent handled. */
const FOLLOW_UP_REASONS = {
  no_route: "Nothing received it.",
  gave_up: "Omnesis could not deliver it.",
  unhandled: "No agent asked about it within 30 minutes.",
  session_closed: "The app that receives it was away for 10 minutes.",
};

/** How a watch is named in a sentence: its label, else the agent's own condition. */
function watchName(watch) {
  const name = watch?.label || watch?.condition;
  return name ? `“${name}”` : null;
}

function watchLink(watchId) {
  return watchId ? { href: `/portal/watches/${encodeURIComponent(watchId)}`, label: "Open watch" } : null;
}

/** The action a call took, said with what it was about where the ledger recorded it. */
function callAction(item) {
  const ok = item.outcome === "ok";
  const subject = item.subject ?? {};
  const name = watchName(item.watch);
  switch (item.method) {
    case "create_watch":
      if (ok && subject.compiling) return "asked for a watch, which was still compiling";
      return name ? `${ok ? "created" : "tried to create"} a watch: ${name}` : null;
    case "update_watch":
      if (subject.instructionsChange) {
        return `${ok ? "asked" : "tried to ask"} to change what ${name ?? "a watch"} does when it fires`;
      }
      if (subject.paused === undefined) return null;
      return `${ok ? "" : "tried to "}${subject.paused ? "pause" : "resume"}${ok ? "d" : ""} ${name ?? "a watch"}`;
    case "get_watch":
      return name ? `${ok ? "read" : "tried to read"} ${name}` : null;
    case "events/subscribe":
    case "events/unsubscribe": {
      const verb = item.method === "events/subscribe" ? ["registered", "register"] : ["removed", "remove"];
      const scope = subject.allWatches ? " for all its watches" : name ? ` for ${name}` : "";
      return `${ok ? verb[0] : `tried to ${verb[1]}`} a webhook${scope}`;
    }
    default:
      return null;
  }
}

/** What one activity row says: a sentence, an optional status chip, a detail line and a link. */
export function watchActivityDisplay(item) {
  const agent = externalAgentNarrativeName(item?.connection);
  if (item?.kind === "call") {
    const labels = CALL_LABELS[item.method];
    const action = callAction(item) ?? (labels ? labels[item.outcome === "ok" ? 0 : 1] : null);
    // The ledger keeps a name it cannot store as written only as its digest.
    const unnamed = typeof item.method !== "string" || item.method.startsWith("sha256:");
    const gone = item.subject?.watchId && !item.watch && item.method !== "delete_watch";
    return {
      sentence: action
        ? `${agent} ${action}`
        : unnamed
          ? `${agent} made a watch call`
          : `${agent} called ${item.method}`,
      chip: CALL_OUTCOMES[item.outcome] ?? null,
      detail:
        [item.webhookHost ? `Webhook on ${item.webhookHost}` : null, gone ? "That watch no longer exists." : null]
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
          label: "Open firing",
        }
      : null;
  if (item?.kind === "outcome") {
    if (item.outcome === "handled") {
      return {
        sentence: name ? `${agent} asked Omnesis about ${name} firing` : `${agent} asked Omnesis about a firing`,
        chip: { label: "Handled", tone: "released" },
        detail: null,
        link: firingLink,
      };
    }
    return {
      sentence: name ? `Omnesis told you ${name} fired and no agent handled it` : "Omnesis told you no agent handled a firing",
      chip: { label: "Not handled", tone: "review" },
      detail: FOLLOW_UP_REASONS[item.reason] ?? null,
      link: firingLink,
    };
  }
  if (item?.kind === "unsent") {
    return {
      sentence: name
        ? `${name} fired, but ${agent} had no webhook for it`
        : `A watch fired, but ${agent} had no webhook for it`,
      chip: { label: "Not sent", tone: "failed" },
      detail: "The agent never subscribed to this watch's events, so nothing was sent.",
      link: firingLink,
    };
  }
  const sentence =
    item?.deliveryKind === "terminated"
      ? `Omnesis told ${agent} its webhook ended`
      : name
        ? `Omnesis told ${agent} that ${name} fired`
        : `Omnesis told ${agent} a watch fired`;
  const host = item?.webhookHost ? `to ${item.webhookHost}` : null;
  const link = item?.deliveryKind === "terminated" ? null : firingLink;
  switch (item?.status) {
    case "delivered":
      return {
        sentence,
        chip: { label: "Delivered", tone: "released" },
        detail: [host, item.attempts > 1 ? `after ${item.attempts} attempts` : null]
          .filter(Boolean)
          .join(" · "),
        link,
      };
    case "abandoned":
      return {
        sentence,
        chip: { label: "Not delivered", tone: "failed" },
        detail: [host, item.lastError].filter(Boolean).join(" · "),
        link,
      };
    case "cancelled":
      return { sentence, chip: { label: "Withdrawn", tone: "unknown" }, detail: host, link };
    default:
      return {
        sentence,
        chip: { label: "Sending", tone: "waiting" },
        detail: [host, item?.lastError ? `last try: ${item.lastError}` : null]
          .filter(Boolean)
          .join(" · "),
        link,
      };
  }
}

const WEBHOOK_STATES = {
  active: { label: "Active", tone: "released" },
  suspended: { label: "Suspended", tone: "failed" },
  ended: { label: "Ended", tone: "unknown" },
};

const ENDED_REASONS = {
  unsubscribed: "removed by the agent",
  expired: "expired",
  "delivery failing": "deliveries kept failing",
};

/** What one webhook row says beside its host. */
export function watchWebhookDisplay(webhook) {
  const chip = WEBHOOK_STATES[webhook?.state] ?? WEBHOOK_STATES.ended;
  const facts = [externalAgentName(webhook?.connection)];
  if (webhook?.registeredBy === "owner") facts.push("The connection's hook, set in Omnesis");
  else if (webhook?.agent) facts.push(`Registered by agent ${webhook.agent}`);
  if (webhook?.state === "ended") {
    const reason = ENDED_REASONS[webhook.endedReason] ?? webhook?.endedReason;
    if (reason) facts.push(`Ended: ${reason}`);
  } else {
    facts.push(
      webhook?.lastDeliveryAt
        ? `Last delivery ${formatPrivacyDate(webhook.lastDeliveryAt)}`
        : "Nothing delivered yet",
    );
    if (webhook?.lastError) facts.push(`Last error: ${webhook.lastError}`);
    if (webhook?.expiresAt) facts.push(`Expires ${formatPrivacyDate(webhook.expiresAt)}`);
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
          "Unknown host"}</span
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
      title=${`Registered ${formatPrivacyDate(webhook.createdAt)}`}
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

  if (webhooks.loading || !activity.loaded) return html`<${Loading} label="Loading watch activity…" />`;
  return html`<div class="privacy-watch-audit">
    <${WatchReviewList} />
    <section>
      <h2 class="privacy-watch-audit-heading">Webhooks</h2>
      ${webhooks.error
        ? html`<div class="privacy-banner error" role="alert">Failed to load webhooks: ${webhooks.error}</div>`
        : webhooks.webhooks.length === 0
          ? html`<p class="privacy-empty">No agent has registered a webhook.</p>`
          : webhooks.webhooks.map((webhook) => html`<${WebhookRow} key=${webhook.id} webhook=${webhook} />`)}
    </section>
    <section>
      <h2 class="privacy-watch-audit-heading">Activity</h2>
      ${activity.error
        ? html`<div class="privacy-banner error" role="alert">Failed to load watch activity: ${errorMessage(activity.error)}</div>`
        : activity.items.length === 0
          ? html`<p class="privacy-empty">No agent has used watches yet.</p>`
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
        label="Load more activity"
      />
    </section>
  </div>`;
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
