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
    if (!approval) throw new Error("Subscription approval response was incomplete.");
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
  return task ? "Approve watch and task" : t("watches.decision.approve");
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
export function ApprovalDestination({ task, askConnections = [], askGrantId = "", onAskGrantId = null, busy = false }) {
  if (!task) return null;
  return html`<section class="watch-approval-destination" aria-label="Delivers to">
    <h2>Delivers to a Claude scheduled task</h2>
    <p>
      The agent asks for each firing to fire the Claude task <code>${task.triggerId}</code>. The task is
      told the watch and firing ids only, and asks Omnesis about the firing through one connection.
    </p>
    ${task.awaitingOwner && onAskGrantId
      ? html`<label class="watch-hook-field">
          <span>Connection that may ask Omnesis about each firing</span>
          <select value=${askGrantId} disabled=${busy} onChange=${(event) => onAskGrantId(event.currentTarget.value)}>
            <option value="">${task.askConnectionName ?? "This watch's connection"}</option>
            ${askConnections
              .filter((choice) => choice.grantId !== task.askGrantId)
              .map((choice) => html`<option key=${choice.grantId} value=${choice.grantId}>${choice.name}</option>`)}
          </select>
        </label>`
      : html`<p class="watch-hook-facts">
          ${task.awaitingOwner ? "Not confirmed yet: it receives nothing until you confirm it on the watch." : "Confirmed."}
        </p>`}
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
    ? html`<div class="privacy-approval-actions" role="group" aria-label="Approval actions">
        <button type="button" class="btn-primary" disabled=${!!busy} onClick=${onApprove}>
          ${watchApproveLabel({ busy: busy === "approve", stepUp, task: Boolean(task?.awaitingOwner) })}
        </button>
        <button type="button" class="privacy-deny-button" disabled=${!!busy} onClick=${onDeny}>
          ${busy === "deny" ? "Declining…" : "Don’t allow"}
        </button>
      </div>`
    : null;
  return html`<div class="privacy-approval-detail privacy-subscription-detail">
    <header class="privacy-detail-header">
      <div>
        <h1>${pending
          ? approval.revision > 1 ? `Approve watch revision ${approval.revision}?` : "Approve this watch?"
          : watchReviewOutcome(approval).label}</h1>
        <p>${watchReviewAgentName(approval)} ${pending ? "wants" : "asked for"} a watch on your private index.</p>
      </div>
    </header>
    <${WatchFiringEstimate} estimate=${approval.firingEstimate} watchId=${approval.firingEstimate?.watchId} pending=${pending} />
    <${ApprovalDestination}
      task=${task}
      askConnections=${askConnections}
      askGrantId=${askGrantId}
      onAskGrantId=${pending ? onAskGrantId : null}
      busy=${!!busy}
    />
    <${ApprovalInstructions} instructions=${approval.instructions} />
    <${WatchReviewSpine} approval=${approval} actions=${actions} error=${error} />
    <dl class="privacy-meta-grid watch-review-facts">
      <div><dt>Workflow handle</dt><dd><code>${shortId(approval.workflowHandle)}</code></dd></div>
      <div><dt>Revision</dt><dd>${approval.revision}</dd></div>
      <div><dt>Push detail</dt><dd>${approval.interpretedCondition?.pushDetail || "existence"}</dd></div>
      <div><dt>${pending ? "Expires" : "Request expiry"}</dt><dd>${formatPrivacyDate(approval.expiresAt)}</dd></div>
      ${approval.resolvedAt
        ? html`<div><dt>Decided</dt><dd>${formatPrivacyDate(approval.resolvedAt)}</dd></div>`
        : null}
      <div><dt>Policy revision</dt><dd><code>${shortId(approval.policyRevision)}</code></dd></div>
    </dl>
    ${Array.isArray(approval.categories) && approval.categories.length > 0
      ? html`<p class="privacy-subscription-note">Privacy categories: ${approval.categories.join(", ")}</p>`
      : null}
    <p class="privacy-subscription-note">
      What the agent says it will do is its own text, quoted exactly. Omnesis never adds
      corpus-derived instructions to it.
    </p>
  </div>`;
}

const WATCHES_BACK = { href: "/portal/watches", label: "Watches" };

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

  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    getSubscriptionApproval(approvalId)
      .then((payload) => {
        if (generation.current !== current) return;
        const detail = subscriptionApprovalDocument(payload);
        if (!detail) throw new Error("Watch request response was incomplete.");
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
        if (generation.current === current) setError(errorMessage(err));
      })
      .finally(() => {
        if (generation.current === current) setLoading(false);
      });
    return () => {
      if (generation.current === current) generation.current += 1;
    };
  }, [approvalId]);

  async function resolve(action) {
    if (busy) return;
    const current = generation.current;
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
        setError("The watch is approved, but its Claude task is not confirmed. Confirm it on the watch's page.");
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
    ${loading ? html`<${Loading} label="Loading watch request…" />` : null}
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
      ? html`<div class="privacy-banner error" role="alert">Failed to load watch request: ${error}</div>`
      : null}
  </div>`;
}
