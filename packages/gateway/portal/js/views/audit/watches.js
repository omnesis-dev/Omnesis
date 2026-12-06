// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Watch audit rows and the standalone review route. The shared timeline combines calls, deliveries and outcomes with Answer and Direct activity. */

import { html } from "htm/preact";

import { navigate } from "../../lib/router.js";
import { CallerMark, externalAgentNarrativeName } from "./shared.js";
import { SubscriptionApprovalRoute } from "../watches/approval.js";
import {
  formatPrivacyDate,
  formatPrivacyTimeOfDay,
  privacyDateTimeAttribute,
  StatusMark,
} from "../shared/privacy-vocabulary.js";

/** What each call did, and how to say it when the call did not go through. */
const CALL_LABELS = {
  create_watch: ["created a watch", "tried to create a watch"],
  list_watches: ["listed its watches", "tried to list its watches"],
  get_watch: ["read a watch", "tried to read a watch"],
  update_watch: ["changed a watch", "tried to change a watch"],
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
  if (item?.kind === "decision") {
    const [verb, what] = DECISIONS[item.decision] ?? DECISIONS.instructions_kept;
    return {
      sentence: `${verb} ${what} ${name ?? "a watch"}, which ${agent} asked to change`,
      chip: null,
      detail: null,
      link: watchLink(item.watchId),
    };
  }
  const firingLink =
    item?.subscriptionId && item?.firingId
      ? {
          href: `/portal/watches/${encodeURIComponent(item.subscriptionId)}/firings/${encodeURIComponent(item.firingId)}`,
          label: "Open firing",
        }
      : null;
  if (item?.kind === "outcome") {
    // Pages from an older gateway still list an agent asking about a firing
    // here; a newer one leaves it to that question's Answer row.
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
        ? `${name} fired, but nothing could reach ${agent}`
        : `A watch fired, but nothing could reach ${agent}`,
      chip: { label: "Not sent", tone: "failed" },
      detail: "The agent had no webhook and no open session for this watch, so nothing was sent.",
      link: firingLink,
    };
  }
  if (item?.kind === "delivery" && item.channel === "stream") {
    const sentence = name ? `Omnesis told ${agent} that ${name} fired` : `Omnesis told ${agent} a watch fired`;
    switch (item.status) {
      case "delivered":
        return { sentence, chip: { label: "Delivered", tone: "released" }, detail: "to its session", link: firingLink };
      case "abandoned":
        return { sentence, chip: { label: "Not delivered", tone: "failed" }, detail: "Its session never collected it.", link: firingLink };
      default:
        return { sentence, chip: { label: "Waiting", tone: "waiting" }, detail: "for its session to collect it", link: firingLink };
    }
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

function Chip({ chip }) {
  return chip ? html`<${StatusMark} tone=${chip.tone} label=${chip.label} />` : null;
}

export function ActivityRow({ item }) {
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

const WATCH_AUDIT_BACK = { href: "/portal/audit/watches", label: "Watches" };

/** One watch review, opened from the Audit page; a decision taken here stays on it. */
export function WatchReviewRoute({ approvalId }) {
  return html`<${SubscriptionApprovalRoute}
    approvalId=${approvalId}
    back=${WATCH_AUDIT_BACK}
    pathAfterResolve=${() => null}
  />`;
}
