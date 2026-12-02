// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One watch request, told as an Answer exchange is told: who asked for the
 * watch and why, how Omnesis read it, what the privacy check found, and who
 * decided.
 *
 * It is drawn from the exchange spine's own parts — the same zones, boundary
 * hairlines, moments, cards and actors — so a watch review and an answer read
 * as the same kind of record. The request, its stated purpose, the reaction
 * the agent wrote and the reviewer's rationale are quoted, because something
 * other than this page wrote them; the sentences about them are Omnesis's own.
 *
 * Nothing here is corpus content: an approval carries the condition the agent
 * wrote, the summary Omnesis compiled from it, and the reviewer's
 * category-level findings, never a document the watch would match.
 */

import { html } from "htm/preact";
import { listSubscriptionApprovals } from "../../api.js";
import { LoadMore } from "../../components/load-more.js";
import { Loading } from "../../components/loading.js";
import { navigate } from "../../lib/router.js";
import { useCursorPage } from "../../lib/use-cursor-page.js";
import {
  errorMessage,
  formatPrivacyDate,
  formatPrivacyDayHeading,
  formatPrivacyRelativeDate,
  formatPrivacyTimeOfDay,
  privacyDateTimeAttribute,
  privacyDayKey,
} from "../shared/privacy-vocabulary.js";
import {
  subscriptionGrounding,
  subscriptionGroundingCopy,
  subscriptionGroundingIsQuiet,
  subscriptionIntegrationName,
  subscriptionReactionText,
  subscriptionSummary,
} from "../watches/vocabulary.js";
import {
  PrivacyBoundaryLine,
  PrivacyMoment,
  PrivacyZone,
  privacyDayBreaks,
} from "./exchange-detail.js";
import {
  CallerMark,
  PRIVACY_PROSE_QUOTE_CLASS,
  PrivacyActor,
  PrivacyFindingChips,
  PrivacyReviewedUnder,
  externalAgentNarrativeName,
  privacyAutomaticCheckFellBack,
  reviewFindings,
} from "./shared.js";

/** The path of one watch review in the Audit page. */
export function watchReviewPath(approvalId) {
  return `/portal/audit/watches/reviews/${encodeURIComponent(approvalId)}`;
}

/**
 * The agent, as the story names it. An approval's `integration` is the same
 * identity record an exchange carries, so the narrative name drops a
 * registry slug the same way.
 */
export function watchReviewAgentName(approval) {
  return approval?.integration
    ? externalAgentNarrativeName(approval.integration)
    : subscriptionIntegrationName(approval);
}

/**
 * Who a caller mark is drawn for: the connected app's logo when its identity
 * names a client, else the paired device's kind.
 */
function watchReviewCaller(approval) {
  return {
    externalAgent: {
      clientName: approval?.integration?.clientName ?? null,
      deviceKind: approval?.integrationDevice?.kind ?? null,
    },
  };
}

/**
 * How a request ended, and who ended it.
 *
 * `label` is the chip, `tone` its colour (the exchange outcome tones: released,
 * kept, review, unknown), and `sentence` the decision card's full statement.
 * A listing row says whether a review ran with `reviewed`; the detail carries
 * the review itself. A null `resolvedBy` (a gateway that does not record who
 * decided) falls back to a decision that names no decider rather than
 * guessing one. A status this build does not know is said to be unknown.
 */
export function watchReviewOutcome(approval) {
  const status = approval?.status;
  const by = approval?.resolvedBy ?? null;
  const reviewed = Boolean(approval?.privacyReview ?? approval?.reviewed);
  switch (status) {
    case "pending":
      return reviewed
        ? {
            label: "Your privacy policy asks you",
            tone: "review",
            sentence: "Your privacy policy asks you to decide. The watch does not run until you approve it.",
          }
        : {
            label: "Waiting for you",
            tone: "review",
            sentence: "Waiting for you to decide. The watch does not run until you approve it.",
          };
    case "approved":
      if (by === "policy") {
        return {
          label: "Allowed by your privacy policy",
          tone: "released",
          sentence: "Your privacy policy allowed this watch without asking you.",
        };
      }
      if (by === "owner") {
        return { label: "You approved", tone: "released", sentence: "You approved this watch." };
      }
      if (by === "operator") {
        return {
          label: "You created it",
          tone: "released",
          sentence: "You wrote this watch yourself, so it needed no approval.",
        };
      }
      return { label: "Approved", tone: "released", sentence: "This watch was approved." };
    case "denied":
      if (by === "policy") {
        return {
          label: "Refused by your privacy policy",
          tone: "kept",
          sentence: "Your privacy policy refused this watch. It does not run.",
        };
      }
      if (by === "owner" || by === "operator") {
        return { label: "You declined", tone: "kept", sentence: "You declined this watch. It does not run." };
      }
      return { label: "Not allowed", tone: "kept", sentence: "This watch was not allowed. It does not run." };
    case "expired":
      return {
        label: "Expired without a decision",
        tone: "unknown",
        sentence: "Nobody decided before the request expired, so it does not run.",
      };
    default:
      return {
        label: "Status not recognised",
        tone: "unknown",
        sentence: "Omnesis reported a state this page cannot read, so it cannot say whether this watch runs.",
      };
  }
}

/**
 * What the privacy check card says, or null when no review ran — then there is
 * no check card, and the decision card alone says who decided.
 */
export function watchReviewCheckCopy(approval) {
  const review = approval?.privacyReview;
  if (!review) return null;
  if (privacyAutomaticCheckFellBack(review)) {
    return "The automatic privacy check could not complete, so it left the decision to you.";
  }
  if (approval.resolvedBy === "policy") {
    if (approval.status === "approved") return "Your privacy policy allows this watch.";
    if (approval.status === "denied") return "Your privacy policy does not allow this watch.";
  }
  return approval.status === "pending"
    ? "Your privacy policy asks you to decide."
    : "Your privacy policy asked you to decide.";
}

function reviewModel(review) {
  const parts = [review?.provider, review?.model].filter(Boolean);
  return parts.length > 0 ? parts.join(" / ") : null;
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/** The outcome as a chip, for a list row or a page header. */
export function WatchReviewOutcomeChip({ approval }) {
  const outcome = watchReviewOutcome(approval);
  return html`<span class=${`privacy-chip privacy-chip--${outcome.tone}`}>${outcome.label}</span>`;
}

/**
 * The request as a spine. `actions` is the pending request's Approve and Don't
 * allow buttons, drawn on the decision card where an exchange draws Share once.
 */
export function WatchReviewSpine({ approval, actions = null, error = null }) {
  const agentName = watchReviewAgentName(approval);
  const outcome = watchReviewOutcome(approval);
  const checkCopy = watchReviewCheckCopy(approval);
  const review = approval.privacyReview ?? null;
  const findings = reviewFindings(review);
  const grounding = subscriptionGrounding(approval);
  const model = reviewModel(review);
  const pending = approval.status === "pending";
  const approved = approval.status === "approved";
  const decidedAt = approval.resolvedAt ?? (approval.status === "expired" ? approval.expiresAt : null);
  // A policy decides when it reviews, so its decision and its review share an
  // instant; a check the owner then decided on ran when the request arrived.
  const checkedAt = approval.resolvedBy === "policy" ? decidedAt : approval.createdAt;
  const changing = approval.revision > 1;

  const moments = [
    { key: "asked", at: approval.createdAt },
    { key: "read", at: null },
    ...(checkCopy ? [{ key: "check", at: checkedAt }] : []),
    { key: "decision", at: decidedAt },
    ...(approved ? [{ key: "left", at: decidedAt }] : []),
  ];
  const dayBreaks = privacyDayBreaks(moments);
  const momentAt = new Map(moments.map((moment) => [moment.key, moment.at]));
  const moment = (key, body) => html`<${PrivacyMoment}
    at=${momentAt.get(key)}
    showDay=${dayBreaks.has(key)}
  >${body}<//>`;

  return html`<div class="privacy-spine watch-review-spine">
    <${PrivacyZone} band="outside">
      ${moment(
        "asked",
        html`<article class="privacy-card privacy-card--outside">
          <header class="privacy-card-head">
            <${PrivacyActor}
              kind="external"
              label=${changing ? `${agentName} asked to change a watch` : `${agentName} asked for a watch`}
              caller=${watchReviewCaller(approval)}
            />
            <time datetime=${privacyDateTimeAttribute(approval.createdAt)}>
              ${formatPrivacyRelativeDate(approval.createdAt)}
            </time>
          </header>
          <p class=${`privacy-card-question ${PRIVACY_PROSE_QUOTE_CLASS}`}>
            ${approval.condition?.description || subscriptionSummary(approval)}
          </p>
          <dl class="privacy-card-facts">
            <div><dt>Caller</dt><dd>${subscriptionIntegrationName(approval)}</dd></div>
            ${approval.integrationDevice
              ? html`<div><dt>Device</dt><dd>${approval.integrationDevice.name}</dd></div>`
              : approval.connection
                ? html`<div><dt>Connected app</dt><dd>${approval.connection.name}</dd></div>`
                : null}
            <div><dt>Workflow</dt><dd>${approval.workflow?.name || "Unnamed workflow"}</dd></div>
            <div>
              <dt>Stated purpose</dt>
              <dd class=${nonEmpty(approval.workflow?.purpose) ? PRIVACY_PROSE_QUOTE_CLASS : null}>
                ${approval.workflow?.purpose || "None supplied."}
              </dd>
            </div>
            ${approval.reaction
              ? html`<div>
                  <dt>When it fires</dt>
                  <dd class=${PRIVACY_PROSE_QUOTE_CLASS}>${subscriptionReactionText(approval.reaction)}</dd>
                </div>`
              : null}
          </dl>
        </article>`,
      )}
    <//>

    <${PrivacyBoundaryLine} label="your machine" />

    <${PrivacyZone} band="inside">
      <div class="privacy-inside">
        ${moment(
          "read",
          html`<article class="privacy-card privacy-card--inside">
            <header class="privacy-card-head">
              <${PrivacyActor} kind="omnesis" label="Omnesis read the watch as" />
            </header>
            <p class="privacy-card-answer">${subscriptionSummary(approval)}</p>
            ${grounding
              ? html`<p
                  class=${`privacy-subscription-grounding ${subscriptionGroundingIsQuiet(grounding) ? "warning" : ""}`}
                >${subscriptionGroundingCopy(grounding)}</p>`
              : null}
          </article>`,
        )}
        ${checkCopy
          ? moment(
              "check",
              html`<article class="privacy-card privacy-card--inside privacy-card--decision">
                <header class="privacy-card-head">
                  <${PrivacyActor} kind="check" label="Privacy check" />
                </header>
                <p class="privacy-decision-sentence">
                  ${checkCopy}
                  <${PrivacyReviewedUnder} review=${review} />
                </p>
                ${nonEmpty(review.rationale)
                  ? html`<p class=${`privacy-decision-reason ${PRIVACY_PROSE_QUOTE_CLASS}`}>${review.rationale}</p>`
                  : null}
                <${PrivacyFindingChips} findings=${findings} />
                ${model ? html`<p class="privacy-card-caveat">Checked by ${model}.</p>` : null}
              </article>`,
            )
          : null}
        ${moment(
          "decision",
          html`<article class="privacy-card privacy-card--inside watch-review-decision">
            <header class="privacy-card-head">
              <${WatchReviewOutcomeChip} approval=${approval} />
            </header>
            <p class="privacy-decision-sentence">${outcome.sentence}</p>
            ${pending
              ? html`<p class="privacy-card-note">
                  If you approve, ${agentName} learns only that the condition occurred. Document
                  identifiers, titles, content, people, source metadata and private evidence stay
                  inside Omnesis.
                </p>`
              : null}
            ${error ? html`<div class="privacy-banner error" role="alert">${error}</div>` : null}
            ${actions}
          </article>`,
        )}
      </div>
    <//>

    ${approved
      ? html`
          <${PrivacyBoundaryLine} label="left your machine" />
          <${PrivacyZone} band="received">
            ${moment(
              "left",
              html`<p class="privacy-card-outside-note">
                ${agentName} can now learn when this condition occurs, and only that it occurred.
                What the watch matched stays on this machine.
              </p>`,
            )}
          <//>
        `
      : null}
  </div>`;
}

/* ── Audit → Watches: the list of reviews ─────────────────────────────────── */

function reviewDays(approvals) {
  const days = [];
  for (const approval of approvals) {
    const key = privacyDayKey(approval.createdAt);
    let day = days.at(-1);
    if (!day || day.key !== key) {
      day = { key, heading: formatPrivacyDayHeading(approval.createdAt), approvals: [] };
      days.push(day);
    }
    day.approvals.push(approval);
  }
  return days;
}

/** What a list row says the agent did. */
export function watchReviewRowSentence(approval) {
  const action = approval?.revision > 1 ? "asked to change a watch" : "asked for a watch";
  return `${watchReviewAgentName(approval)} ${action}`;
}

function WatchReviewRow({ approval }) {
  const href = watchReviewPath(approval.id);
  return html`<a
    class="privacy-feed-row"
    href=${href}
    onClick=${(event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      navigate(href);
    }}
  >
    <span class="privacy-feed-main">
      <span class="privacy-feed-question">
        <strong class="privacy-feed-asker"
          ><${CallerMark} caller=${approval.integration} size=${14} class="privacy-feed-device" />${watchReviewRowSentence(approval)}</strong
        >${" "}<span class="privacy-feed-quote">“${subscriptionSummary(approval)}”</span>
      </span>
      <span class="privacy-feed-meta"><${WatchReviewOutcomeChip} approval=${approval} /></span>
    </span>
    <time
      class="privacy-feed-time"
      datetime=${privacyDateTimeAttribute(approval.createdAt)}
      title=${formatPrivacyDate(approval.createdAt)}
    >${formatPrivacyTimeOfDay(approval.createdAt)}</time>
    <span class="privacy-row-chevron" aria-hidden="true">›</span>
  </a>`;
}

/** Every watch request agents made, newest first, each opening its review. */
export function WatchReviewList() {
  const reviews = useCursorPage({
    resetKey: "watch-reviews",
    pageSize: 20,
    // No status: decided and expired requests are as much the record as
    // pending ones.
    loadPage: ({ limit, cursor }) => listSubscriptionApprovals({ status: null, limit, cursor }),
    itemKey: (approval) => approval.id,
    selectItems: (payload) => payload?.approvals ?? [],
  });
  if (!reviews.loaded) return html`<${Loading} label="Loading watch reviews…" />`;
  return html`<section class="watch-review-list">
    <h2 class="privacy-watch-audit-heading">Watch reviews</h2>
    ${reviews.error
      ? html`<div class="privacy-banner error" role="alert">Failed to load watch reviews: ${errorMessage(reviews.error)}</div>`
      : reviews.items.length === 0
        ? html`<p class="privacy-empty">No agent has asked for a watch.</p>`
        : reviewDays(reviews.items).map(
            (day) => html`<section class="privacy-feed-day" key=${day.key}>
              <h3 class="privacy-feed-day-heading">${day.heading}</h3>
              ${day.approvals.map((approval) => html`<${WatchReviewRow} key=${approval.id} approval=${approval} />`)}
            </section>`,
          )}
    <${LoadMore}
      hasMore=${reviews.hasMore}
      loading=${reviews.loadingMore}
      error=${reviews.loadMoreError}
      onLoadMore=${reviews.loadMore}
      label="Load more watch reviews"
    />
  </section>`;
}
