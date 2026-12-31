// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Reusable Answer rows, pending review cards and standalone approval details. The shared Audit timeline owns filters, pagination and day grouping. */

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";

import {
  approvePrivacyApproval,
  denyPrivacyApproval,
  getPrivacyApproval,
} from "../../api.js";
import { LoadFailure } from "../../components/load-failure.js";
import { Loading } from "../../components/loading.js";
import { usePortalSignal, useSignalFallback } from "../../lib/portal-signals.js";
import { navigate } from "../../lib/router.js";
import {
  errorMessage,
  formatPrivacyDate,
  formatPrivacyRelativeDate,
  formatPrivacyTimeOfDay,
  privacyDateTimeAttribute,
} from "../shared/privacy-vocabulary.js";
import { PrivacyCitationList } from "./citations.js";
import { ExchangeWatchFiringNote } from "./watch-firing-link.js";
import {
  CallerMark,
  PrivacyActor,
  PrivacyAnswerContent,
  PrivacyFeedOutcome,
  PrivacyFindingChips,
  PrivacyReviewedUnder,
  exchangeDetailPath,
  externalAgentNarrativeName,
  privacyApprovalDocument,
  privacyFailureDiagnostics,
  privacyPauseCopy,
  privacyResolutionCopy,
  reviewFindings,
} from "./shared.js";
import { t } from "../../lib/i18n.js";
import { currentPortalPath } from "../../lib/return-path.js";

export function isPendingReview(exchange) {
  return exchange?.outcome === "needs_review" && exchange?.approval?.status === "pending";
}

/**
 * The pinned review card takes an approval-shaped record from either the feed
 * or the dedicated approval route.
 */
export function PrivacyReviewCard({
  approval,
  busy,
  error,
  onApprove,
  onDeny,
}) {
  const agentName = externalAgentNarrativeName(approval);
  const candidateAvailable = typeof approval.candidateAnswer === "string"
    && approval.candidateAnswer.trim().length > 0;
  const pause = privacyPauseCopy(approval.review);
  const findings = reviewFindings(approval.review);

  return html`
    <article class="privacy-review-card">
      <header class="privacy-review-card-head">
        <${PrivacyActor}
          kind="external"
          label=${t("access.audit.activity.agentAsked", { agent: agentName })}
          caller=${approval}
        />
        <time datetime=${privacyDateTimeAttribute(approval.createdAt)}>
          ${formatPrivacyRelativeDate(approval.createdAt)}
        </time>
      </header>

      <p class="privacy-review-question">${approval.question}</p>

      <div class="privacy-review-answer">
        <span class="privacy-review-answer-label">${t("access.audit.activity.answerHeld")}</span>
        ${candidateAvailable
          ? html`<${PrivacyAnswerContent}
              answer=${approval.candidateAnswer}
              className="privacy-held-answer"
            />`
          : html`<div class="privacy-answer-unavailable" role="status">
              <strong>${t("access.audit.activity.answerUnavailableTitle")}</strong>
              <p>${t("access.audit.activity.answerUnavailableBody")}</p>
            </div>`}
        ${candidateAvailable
          ? html`<${PrivacyCitationList}
              citations=${approval.candidateCitations}
              baseline=${approval.candidateCitationBaseline ?? null}
              heading=${t("access.audit.activity.citationsToShareHeading")}
              note=${t("access.audit.activity.citationsToShareNote")}
            />`
          : null}
      </div>

      <div class="privacy-review-reason">
        <strong>${pause.title}</strong>
        <p>${pause.message}</p>
        <${PrivacyReviewedUnder} review=${approval.review} />
        <${PrivacyFindingChips} findings=${findings} limit=${3} />
      </div>

      ${error ? html`<div class="privacy-banner error" role="alert">${error}</div>` : null}

      <div class="privacy-approval-actions" role="group" aria-label=${t("access.audit.activity.approvalActionsAria")}>
        <button
          type="button"
          class="btn-primary privacy-share-button"
          disabled=${Boolean(busy) || !candidateAvailable}
          onClick=${onApprove}
        >
          ${busy === "approve" ? t("access.audit.activity.approving") : t("access.audit.activity.shareOnce")}
        </button>
        <button
          type="button"
          class="privacy-deny-button"
          disabled=${Boolean(busy)}
          onClick=${onDeny}
        >${busy === "deny" ? t("access.audit.activity.notSharing") : t("access.audit.activity.dontShare")}</button>
      </div>
    </article>
  `;
}

/** The instant a row is filed under: when it concluded, else when it began. */
export function privacyFeedRowInstant(exchange) {
  return exchange?.sharedAt ?? exchange?.resolvedAt ?? exchange?.createdAt ?? null;
}

/**
 * One exchange, one row. The question is the row's identity; the outcome and
 * the time say what became of it.
 *
 * The time is a clock reading rather than a distance, because the row sits
 * under a heading that already carries the day: a column of them at one x is
 * read as a sequence, where twelve rows each saying "yesterday" are not. The
 * full instant stays on the element for anyone who hovers or reads the markup.
 */
export function PrivacyFeedRow({ exchange, instant = privacyFeedRowInstant(exchange) }) {
  const agentName = externalAgentNarrativeName(exchange);
  const href = exchangeDetailPath(exchange.conversationId, exchange.taskId, currentPortalPath());
  const at = instant;
  // The chip already says an answer failed; this says which failure it was, so
  // a run of failed rows is legible as one cause or several without opening
  // each one.
  const failureCode = privacyFailureDiagnostics(exchange)?.code ?? null;
  return html`<a
    class="privacy-feed-row"
    href=${href}
    onClick=${(event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      navigate(href);
    }}
  >
    <span class="privacy-feed-main">
      <span class="privacy-feed-question">
        <strong class="privacy-feed-asker"><${CallerMark} caller=${exchange} size=${14} class="privacy-feed-device" />${t("access.audit.activity.agentAsked", { agent: agentName })}</strong> <span class="privacy-feed-quote">“${exchange.question}”</span>
      </span>
      <span class="privacy-feed-meta">
        <${PrivacyFeedOutcome} exchange=${exchange} />
        ${failureCode ? html`<code class="privacy-feed-failure">${failureCode}</code>` : null}
        ${/* The row is itself the link to the exchange, so the policy is
              named here and linked from the detail it opens. */ null}
        <${PrivacyReviewedUnder} review=${exchange.review} link=${false} />
        <${ExchangeWatchFiringNote} exchange=${exchange} />
      </span>
    </span>
    <time
      class="privacy-feed-time"
      datetime=${privacyDateTimeAttribute(at)}
      title=${formatPrivacyDate(at)}
    >${formatPrivacyTimeOfDay(at)}</time>
    <span class="privacy-row-chevron" aria-hidden="true">›</span>
  </a>`;
}

/**
 * Shapes a pending feed exchange like the approval detail used by the card.
 */
export function pinnedApprovalRecord(exchange) {
  return {
    id: exchange.approval.id,
    taskId: exchange.taskId,
    workflowId: exchange.workflowId,
    conversationId: exchange.conversationId,
    workflowName: exchange.workflow?.name ?? "",
    workflowPurpose: exchange.workflow?.purpose ?? "",
    question: exchange.question,
    candidateAnswer: exchange.pendingCandidate,
    candidateCitations: exchange.pendingCitations ?? [],
    // What the agent drafted, so the card marks what the check withheld; only
    // when the draft was recorded, since without it nothing can be compared.
    candidateCitationBaseline: exchange.draftAnswer ? (exchange.draftCitations ?? []) : null,
    status: exchange.approval.status,
    createdAt: exchange.createdAt,
    expiresAt: exchange.approval.expiresAt,
    resolvedAt: exchange.approval.resolvedAt ?? null,
    sharedAt: null,
    review: exchange.review,
    externalAgent: exchange.externalAgent,
  };
}

/**
 * The held answers waiting for a decision, as review cards. `approvals` are approval-shaped
 * records; `total` is how many wait altogether, which can be more than are shown.
 */
export function PrivacyPendingReviews({ approvals, total = approvals.length, onResolved }) {
  const [busy, setBusy] = useState(null);
  const [errors, setErrors] = useState({});

  async function resolve(approvalId, action) {
    if (busy) return;
    setBusy(`${approvalId}:${action}`);
    setErrors((previous) => ({ ...previous, [approvalId]: null }));
    try {
      const response = action === "approve"
        ? await approvePrivacyApproval(approvalId)
        : await denyPrivacyApproval(approvalId);
      onResolved(privacyResolutionCopy(response, approvals.find(({ id }) => id === approvalId)));
    } catch (err) {
      setErrors((previous) => ({ ...previous, [approvalId]: errorMessage(err) }));
    } finally {
      setBusy(null);
    }
  }

  if (approvals.length === 0) return null;
  const count = Math.max(total, approvals.length);

  return html`<section class="privacy-pending" aria-label=${t("access.audit.activity.pendingAria")}>
    <header class="privacy-section-head">
      <h2>${count === 1 ? t("access.audit.activity.pendingOne") : t("access.audit.activity.pendingMany", { count })}</h2>
    </header>
    ${approvals.map((approval) => {
      const approvalId = approval.id;
      return html`<${PrivacyReviewCard}
        key=${approvalId}
        approval=${approval}
        busy=${busy?.startsWith(`${approvalId}:`) ? busy.split(":").pop() : null}
        error=${errors[approvalId] ?? null}
        onApprove=${() => resolve(approvalId, "approve")}
        onDeny=${() => resolve(approvalId, "deny")}
      />`;
    })}
  </section>`;
}

/**
 * A single approval opened by id. The landing feed pins pending reviews inline,
 * so this route serves links that name one approval on its own — a push
 * notification, a bookmark — and points at the exchange detail once the
 * approval is no longer pending.
 */
export function PrivacyApprovalRoute({ approvalId }) {
  const [approval, setApproval] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [resolution, setResolution] = useState(null);
  const generation = useRef(0);

  function load() {
    const current = ++generation.current;
    setApproval(null);
    setResolution(null);
    setBusy(null);
    setLoading(true);
    setError(null);
    getPrivacyApproval(approvalId)
      .then((payload) => {
        if (generation.current !== current) return;
        const detail = privacyApprovalDocument(payload);
        if (!detail) throw new Error(t("access.audit.activity.approvalIncomplete"));
        setApproval(detail);
      })
      .catch((err) => {
        if (generation.current === current) setError(errorMessage(err));
      })
      .finally(() => {
        if (generation.current === current) setLoading(false);
      });
  }

  useEffect(() => {
    load();
    return () => { generation.current += 1; };
  }, [approvalId]);

  // The answer can be decided on a phone, in another tab or by the owner's hook
  // while it is read here. Its text never changes; only what may be done with it.
  async function refresh() {
    const current = generation.current;
    try {
      const detail = privacyApprovalDocument(await getPrivacyApproval(approvalId));
      if (generation.current !== current || !detail) return;
      setApproval(detail);
      if (detail.status !== "pending") setError(null);
    } catch (err) {
      if (generation.current !== current || err?.status !== 404) return;
      setApproval(null);
      setError(errorMessage(err));
    }
  }
  const waiting = !busy && approval?.status === "pending";
  usePortalSignal("answers", refresh, { enabled: waiting });
  useSignalFallback(refresh, { enabled: waiting });

  async function resolve(action) {
    if (busy) return;
    const current = ++generation.current;
    setBusy(action);
    setError(null);
    try {
      const response = action === "approve"
        ? await approvePrivacyApproval(approvalId)
        : await denyPrivacyApproval(approvalId);
      if (generation.current !== current) return;
      setApproval(null);
      setResolution(privacyResolutionCopy(response, approval));
    } catch (err) {
      if (generation.current === current) setError(errorMessage(err));
    } finally {
      if (generation.current === current) setBusy(null);
    }
  }

  return html`
    <div class="privacy-view">
      <a
        class="doc-back"
        href="/portal/audit"
        onClick=${(event) => { event.preventDefault(); navigate("/portal/audit"); }}
      >${t("access.audit.activity.backToActivity")}</a>

      ${loading ? html`<${Loading} variant="detail" label=${t("access.audit.activity.loadingReview")} />` : null}
      ${!loading && resolution
        ? html`<div class="privacy-resolution" role="status">
            <h1>${resolution.title}</h1>
            <p>${resolution.message}</p>
            <button type="button" class="btn-secondary" onClick=${() => navigate("/portal/audit")}>
              ${t("access.audit.activity.backToActivityBtn")}
            </button>
          </div>`
        : null}
      ${!loading && !resolution && approval && approval.status === "pending"
        ? html`<${PrivacyReviewCard}
            approval=${approval}
            busy=${busy}
            error=${error}
            onApprove=${() => resolve("approve")}
            onDeny=${() => resolve("deny")}
          />`
        : null}
      ${!loading && !resolution && approval && approval.status !== "pending"
        ? html`<div class="privacy-banner" role="status">
            ${t("access.audit.activity.alreadyDecided")}
            <a
              href=${exchangeDetailPath(approval.conversationId, approval.taskId)}
              onClick=${(event) => {
                event.preventDefault();
                navigate(exchangeDetailPath(approval.conversationId, approval.taskId));
              }}
            >${t("access.audit.activity.seeWhatHappened")}</a>
          </div>`
        : null}
      ${!loading && !resolution && !approval && error
        ? html`<${LoadFailure} message=${t("access.audit.activity.loadReviewFailed", { error })} onRetry=${load} />`
        : null}
    </div>
  `;
}
