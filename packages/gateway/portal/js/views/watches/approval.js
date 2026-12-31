// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The approval half of a watch's lifecycle: the inbox rows, the request an
 * integration made in full, and the decision the operator takes on it.
 */

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";

import {
  approveSubscriptionApproval,
  denySubscriptionApproval,
  getSubscriptionApproval,
  getWatchHook,
  listSubscriptionApprovals,
} from "../../api.js";
import { t } from "../../lib/i18n.js";
import { Loading } from "../../components/loading.js";
import { LoadFailure } from "../../components/load-failure.js";
import { usePortalSignal, useSignalFallback } from "../../lib/portal-signals.js";
import { watchPageHref } from "../../lib/watch-paths.js";
import { navigate } from "../../lib/router.js";
import {
  PrivacyStatus,
  errorMessage,
  formatPrivacyDate,
  formatPrivacyRelativeDate,
  shortId,
} from "../shared/privacy-vocabulary.js";
import {
  WatchReviewSpine,
  watchReviewAgentName,
  watchReviewCaller,
  watchReviewOutcome,
} from "../audit/watch-review.js";
import { CallerMark } from "../audit/shared.js";
import { WatchNeedsApprovalMark } from "./needs-approval.js";
import {
  subscriptionApprovalDocument,
  subscriptionIntegrationName,
  subscriptionSummary,
} from "./vocabulary.js";
import { ApprovalInstructions } from "./watch-instructions.js";
import { WatchFiringEstimate } from "./firing-estimate.js";

/**
 * Resolves a watch request, and treats a failed POST as undecided unless one
 * authoritative read proves otherwise: a decision that may have committed is
 * worse to misreport than a decision that plainly failed.
 */
export async function resolveSubscriptionApprovalRequest(approvalId, action, confirmTask, { stepUpAnnounced = false } = {}) {
  let actionError;
  try {
    const payload = action === "approve"
      ? await approveSubscriptionApproval(approvalId, confirmTask, { stepUpAnnounced })
      : await denySubscriptionApproval(approvalId);
    const approval = subscriptionApprovalDocument(payload);
    if (!approval) throw new Error(t("content.watches.approval.incomplete"));
    return approval;
  } catch (error) {
    actionError = error;
  }

  try {
    const approval = subscriptionApprovalDocument(await getSubscriptionApproval(approvalId));
    if (approval && approval.status !== "pending") return approval;
  } catch {
    // Preserve the action failure if current state cannot prove that it committed.
  }
  throw actionError;
}

/**
 * Whether approving a watch here asks for the owner's passkey, as the gateway
 * says on its list of watch requests (`stepUpRequired`). False until read, on a
 * gateway that does not say, and when the read fails: the approval still runs
 * the passkey step if the gateway asks for it, only without the button
 * announcing it.
 */
export function useWatchApprovalStepUp(active) {
  const [required, setRequired] = useState(false);
  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    listSubscriptionApprovals({ status: "pending", limit: 1 })
      .then((payload) => {
        if (live) setRequired(payload?.stepUpRequired === true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [active]);
  return required;
}

/** The approve button's words, saying so when the passkey comes next. */
export function watchApproveLabel({ busy = false, stepUp = false, task = false } = {}) {
  if (busy) return t("watches.decision.approving");
  if (stepUp) return task ? t("watches.decision.approveTaskWithPasskey") : t("watches.decision.approveWithPasskey");
  return task ? t("watches.decision.approveTask") : t("watches.decision.approve");
}

/** The Claude task an agent supplied with the watch, or null. */
export function approvalClaudeTask(approval) {
  const destination = approval?.deliverTo;
  return destination?.kind === "claude_task" && typeof destination.triggerId === "string" ? destination : null;
}

/**
 * Where the watch delivers, when its agent named a Claude task: the task's
 * trigger id (never its token) and, while the owner still has to confirm it,
 * the connection allowed to ask Omnesis about each firing.
 */
export function ApprovalDestination({ task, status, askConnections = [], askGrantId = "", onAskGrantId = null, busy = false }) {
  if (!task) return null;
  // Use a document navigation. Switching tabs in place would reuse the
  // pending disclosure that opened this review, hiding the delivery controls.
  const deliveryHref = status === "approved" && task.awaitingOwner && task.watchId
    ? watchPageHref(task.watchId, "delivery")
    : null;
  if (status === "denied" || status === "expired") {
    return html`<section class="watch-approval-destination">
      <h2>${t("content.watches.approval.inactiveTask")}</h2>
      <code>${task.triggerId}</code>
    </section>`;
  }
  return html`<section class="watch-approval-destination" aria-label=${t("content.watches.approval.deliversToAria")}>
    <h2>${t("content.watches.approval.deliversToClaude")}</h2>
    <p>
      ${t("content.watches.approval.deliversToClaudeDescPrefix")}<code>${task.triggerId}</code>${t("content.watches.approval.deliversToClaudeDescSuffix")}
    </p>
    ${task.awaitingOwner && onAskGrantId
      ? html`<label class="watch-hook-field">
          <span>${t("content.watches.approval.askConnectionLabel")}</span>
          <select value=${askGrantId} disabled=${busy} onChange=${(event) => onAskGrantId(event.currentTarget.value)}>
            <option value="">${task.askConnectionName ?? t("content.watches.approval.thisWatchConnection")}</option>
            ${askConnections
              .filter((choice) => choice.grantId !== task.askGrantId)
              .map((choice) => html`<option key=${choice.grantId} value=${choice.grantId}>${choice.name}</option>`)}
          </select>
        </label>`
      : html`<p class="watch-hook-facts">
          ${task.awaitingOwner ? t("content.watches.approval.notConfirmedYet") : t("content.watches.approval.confirmed")}
        </p>`}
    ${deliveryHref
      ? html`<a class="watch-link" href=${deliveryHref}>${t("content.watches.approval.reviewDelivery")}</a>`
      : null}
  </section>`;
}

export function SubscriptionApprovalList({ approvals }) {
  if (approvals.length === 0) return null;
  return html`<ul class="privacy-approval-list privacy-subscription-approval-list">
    ${approvals.map((approval) => html`<li key=${approval.id}>
      <a
        class="privacy-approval-row"
        href=${`/portal/watches/approvals/${encodeURIComponent(approval.id)}`}
        onClick=${(event) => {
          event.preventDefault();
          navigate(`/portal/watches/approvals/${encodeURIComponent(approval.id)}`);
        }}
      >
        <span class="privacy-approval-main">
          <strong class="watch-request-title"
            ><${CallerMark} caller=${watchReviewCaller(approval)} size=${16} class="privacy-feed-device"
            />${subscriptionIntegrationName(approval)} wants a new watch</strong>
          <span>${subscriptionSummary(approval)}</span>
        </span>
        <span class="privacy-conversation-meta">${formatPrivacyRelativeDate(approval.createdAt)}</span>
        ${approval.status === "pending"
          ? html`<${WatchNeedsApprovalMark} />`
          : html`<${PrivacyStatus} status=${approval.status} quiet />`}
      </a>
    </li>`)}
  </ul>`;
}

/**
 * One watch request in full: the request told as a review spine — the same
 * telling an Answer exchange gets — with the decision on its last card while
 * it waits, and the record's identifiers under it.
 */
export function SubscriptionApprovalDetail({
  approval,
  busy,
  error,
  onApprove,
  onDeny,
  askConnections = [],
  askGrantId = "",
  onAskGrantId = null,
  stepUp = false,
}) {
  const pending = approval.status === "pending";
  const task = approvalClaudeTask(approval);
  const actions = pending
    ? html`<div class="privacy-approval-actions" role="group" aria-label=${t("content.watches.approval.actionsAria")}>
        <button type="button" class="btn-primary" disabled=${!!busy} onClick=${onApprove}>
          ${watchApproveLabel({ busy: busy === "approve", stepUp, task: Boolean(task?.awaitingOwner) })}
        </button>
        <button type="button" class="privacy-deny-button" disabled=${!!busy} onClick=${onDeny}>
          ${busy === "deny" ? t("content.watches.approval.declining") : t("content.watches.approval.dontAllow")}
        </button>
      </div>`
    : null;
  return html`<div class="privacy-approval-detail privacy-subscription-detail">
    <header class="privacy-detail-header">
      <div>
        <h1>${pending
          ? approval.revision > 1 ? t("content.watches.approval.approveRevisionTitle", { revision: approval.revision }) : t("content.watches.approval.approveTitle")
          : watchReviewOutcome(approval).label}</h1>
        <p>${pending ? t("content.watches.approval.agentWantsSubtitle", { agent: watchReviewAgentName(approval) }) : t("content.watches.approval.agentAskedSubtitle", { agent: watchReviewAgentName(approval) })}</p>
      </div>
    </header>
    ${pending ? html`<blockquote class="watch-review-condition">${approval.condition.description}</blockquote>` : null}
    <${WatchFiringEstimate} estimate=${approval.firingEstimate} watchId=${approval.firingEstimate?.watchId} pending=${pending} />
    <${ApprovalDestination}
      status=${approval.status}
      task=${task}
      askConnections=${askConnections}
      askGrantId=${askGrantId}
      onAskGrantId=${pending ? onAskGrantId : null}
      busy=${!!busy}
    />
    <${ApprovalInstructions} instructions=${approval.instructions} />
    <${WatchReviewSpine} approval=${approval} actions=${actions} error=${error} />
    <dl class="privacy-meta-grid watch-review-facts">
      <div><dt>${t("content.watches.approval.factWorkflowHandle")}</dt><dd><code>${shortId(approval.workflowHandle)}</code></dd></div>
      <div><dt>${t("content.watches.approval.factRevision")}</dt><dd>${approval.revision}</dd></div>
      <div><dt>${t("content.watches.approval.factPushDetail")}</dt><dd>${approval.interpretedCondition?.pushDetail || t("content.watches.approval.pushDetailExistence")}</dd></div>
      <div><dt>${pending ? t("content.watches.approval.factExpires") : t("content.watches.approval.factRequestExpiry")}</dt><dd>${formatPrivacyDate(approval.expiresAt)}</dd></div>
      ${approval.resolvedAt
        ? html`<div><dt>${t("content.watches.approval.factDecided")}</dt><dd>${formatPrivacyDate(approval.resolvedAt)}</dd></div>`
        : null}
      <div><dt>${t("content.watches.approval.factPolicyRevision")}</dt><dd><code>${shortId(approval.policyRevision)}</code></dd></div>
    </dl>
    ${Array.isArray(approval.categories) && approval.categories.length > 0
      ? html`<p class="privacy-subscription-note">${t("content.watches.approval.privacyCategories", { categories: approval.categories.join(", ") })}</p>`
      : null}
    <p class="privacy-subscription-note">
      ${t("content.watches.approval.agentTextNote")}
    </p>
  </div>`;
}

const WATCHES_BACK = { href: "/portal/watches", get label() { return t("content.watches.backLabel"); } };

/** After a decision from the Watches inbox: the approved watch, or the inbox. */
function watchesPathAfter(resolvedApproval) {
  return resolvedApproval.status === "approved"
    ? `/portal/watches/${encodeURIComponent(resolvedApproval.subscriptionId)}`
    : "/portal/watches";
}

/**
 * One watch request on its own page. `back` names where the page was opened
 * from; `pathAfterResolve` returns where a decision leads, or null to stay on
 * the request and show it decided.
 */
export function SubscriptionApprovalRoute({
  approvalId,
  back = WATCHES_BACK,
  pathAfterResolve = watchesPathAfter,
}) {
  const [approval, setApproval] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [askConnections, setAskConnections] = useState([]);
  const [askGrantId, setAskGrantId] = useState("");
  const generation = useRef(0);
  const stepUp = useWatchApprovalStepUp(approval?.status === "pending");
  const refreshVersion = useRef(0);

  // Another phone, tab or the owner's hook can settle the request while it
  // is open. Keep the current choice until the reviewed destination changes.
  const refresh = async () => {
    const version = ++refreshVersion.current;
    const current = generation.current;
    try {
      const detail = subscriptionApprovalDocument(await getSubscriptionApproval(approvalId));
      if (version !== refreshVersion.current || current !== generation.current || !detail) return;
      if (approvalClaudeTask(detail)?.askGrantId !== approvalClaudeTask(approval)?.askGrantId ||
          approvalClaudeTask(detail)?.triggerId !== approvalClaudeTask(approval)?.triggerId) {
        setAskGrantId("");
      }
      setApproval(detail);
      if (detail.status !== "pending") setError(null);
    } catch {
      // Keep the last review. The writer still checks that it is pending.
    }
  };
  // The approval service may confirm delivery separately from the watch.
  const waitingForTask = approval?.status === "approved" && approvalClaudeTask(approval)?.awaitingOwner === true;
  const watching = !busy && (approval?.status === "pending" || waitingForTask);
  usePortalSignal("watches", refresh, { enabled: watching });
  useSignalFallback(refresh, { enabled: watching });

  function load() {
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    getSubscriptionApproval(approvalId)
      .then((payload) => {
        if (generation.current !== current) return;
        const detail = subscriptionApprovalDocument(payload);
        if (!detail) throw new Error(t("content.watches.approval.requestIncomplete"));
        setApproval(detail);
        const task = approvalClaudeTask(detail);
        if (detail.status === "pending" && task?.awaitingOwner) {
          // The choices only; a failed read leaves the watch's own connection.
          getWatchHook(task.watchId)
            .then((hook) => {
              if (generation.current === current) setAskConnections(hook?.askConnections ?? []);
            })
            .catch(() => {});
        }
      })
      .catch((err) => {
        if (generation.current === current) setError(err?.serverMessage ?? errorMessage(err));
      })
      .finally(() => {
        if (generation.current === current) setLoading(false);
      });
  }

  useEffect(() => {
    load();
    return () => { generation.current += 1; };
  }, [approvalId]);

  async function resolve(action) {
    if (busy) return;
    const current = generation.current;
    refreshVersion.current += 1;
    setBusy(action);
    setError(null);
    try {
      // Approving the watch confirms the task the agent supplied with it, with
      // the connection the owner chose to ask about its firings.
      const task = approvalClaudeTask(approval);
      const confirmTask = action === "approve" && task?.awaitingOwner
        ? (askGrantId ? { askGrantId } : {})
        : undefined;
      const resolvedApproval = await resolveSubscriptionApprovalRequest(approvalId, action, confirmTask, {
        stepUpAnnounced: action === "approve" && stepUp,
      });
      if (generation.current !== current) return;
      const confirmed = approvalClaudeTask(resolvedApproval);
      if (confirmTask && resolvedApproval.status === "approved" && confirmed?.awaitingOwner) {
        setApproval(resolvedApproval);
        setError(t("content.watches.approval.taskNotConfirmed"));
        return;
      }
      const next = pathAfterResolve(resolvedApproval);
      if (next) navigate(next);
      else setApproval(resolvedApproval);
    } catch (err) {
      if (generation.current === current) setError(errorMessage(err));
    } finally {
      if (generation.current === current) setBusy(null);
    }
  }

  return html`<div class="privacy-view">
    <a class="doc-back" href=${back.href} onClick=${(event) => {
      event.preventDefault();
      navigate(back.href);
    }}>← ${back.label}</a>
    ${loading ? html`<${Loading} variant="detail" label=${t("content.watches.approval.loadingRequest")} />` : null}
    ${!loading && approval
      ? html`<${SubscriptionApprovalDetail}
          approval=${approval}
          busy=${busy}
          error=${error}
          onApprove=${() => resolve("approve")}
          onDeny=${() => resolve("deny")}
          askConnections=${askConnections}
          askGrantId=${askGrantId}
          onAskGrantId=${setAskGrantId}
          stepUp=${stepUp}
        />`
      : null}
    ${!loading && !approval && error
      ? html`<${LoadFailure} message=${t("content.watches.approval.loadFailed", { error })} onRetry=${load} />`
      : null}
  </div>`;
}
