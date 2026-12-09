// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One watch's page: Activity (its firings), Instructions & approvals,
 * Delivery and Technical, under breadcrumbs back to the list — and the list
 * itself.
 */

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { TabBar } from "../../components/tab-bar.js";
import { useEffect, useRef, useState } from "preact/hooks";

import {
  deleteWatchV2Watch,
  getWatchV2Watch,
  listPrivacySubscriptionFirings,
  getStatus,
  listWatchV2Firings,
  pauseWatchV2Watch,
  restampWatchV2Watch,
  resumeWatchV2Watch,
  testWatchV2Route,
} from "../../api.js";
import { firingDeliveryStatus, runtimeFiringDeliveryRecord, watchDeliveryRoute, watchRouteSummary } from "./delivery.js";
import { CallerMark, externalAgentConnectionName, externalAgentNarrativeName } from "../audit/shared.js";
import { RowActionMenu } from "../../components/row-action-menu.js";
import { WatchSettingsView } from "./settings.js";
import { WatchInstructionChangeCard, useWatchInstructions } from "./watch-instructions.js";
import {
  approvalClaudeTask,
  resolveSubscriptionApprovalRequest,
  useWatchApprovalStepUp,
  watchApproveLabel,
} from "./approval.js";
import { purgePrivacySubscription, revokePrivacySubscriptionRequest } from "./revoke.js";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { DocChip } from "../../components/doc-chip.js";
import { Loading } from "../../components/loading.js";
import { plainNavigation } from "../../lib/navigation.js";
import { navigate } from "../../lib/router.js";
import { lazy } from "../../lib/lazy.js";
import {
  watchAuditHref,
  watchFiringPageHref,
  watchPageHref,
  watchTechnicalHref,
} from "../../lib/watch-paths.js";
import { WatchBreadcrumbs } from "./breadcrumbs.js";
import { WatchInstructionsTab } from "./instructions-tab.js";
import {
  errorMessage,
  formatPrivacyDate,
  formatPrivacyRelativeDate,
  formatPrivacyTimeOfDay,
  privacyCollection,
  privacyDateTimeAttribute,
} from "../shared/privacy-vocabulary.js";

// The canvas, state and trace are an engineer's view and the heaviest code on
// the page, so they load when the Technical tab first opens.
const WatchTechnicalView = lazy(() => import("../watch-debug.js").then((m) => m.WatchTechnicalView));
import {
  canPurgePrivacySubscription,
  canRevokePrivacySubscription,
  firingDeliveryStatusLabel,
  installedWatchDelivery,
  installedWatchDocument,
  installedWatchStatusLabel,
  installedWatchLabel,
  installedWatchRequest,
  installedWatchTitle,
  isDriftedWatch,
  isSurfaceReviewWatch,
  watchAskedBy,
  watchDeliveryLabel,
  watchDiagnosticsList,
  displayedWatchStatus,
  watchDisclosure,
  watchDriftEntries,
  watchInstant,
  watchNeedsDecision,
  watchPausable,
  supportsWatchOwnerPause,
  watchPendingInstructionChange,
  watchVerdictMark,
} from "./vocabulary.js";
import { WatchNeedsApprovalMark } from "./needs-approval.js";


/**
 * What waits for the owner first, then the newest watch first, finished
 * watches last. Paused and active share one run: a paused watch is a fact about
 * that watch, not a reason to bury the one an agent added a minute ago.
 */
export function orderedInstalledWatches(watches) {
  const rank = (watch) => (watchNeedsDecision(watch)
    ? 0
    : watch.status === "active" || watch.status === "paused" ? 1 : 2);
  return [...watches].sort((left, right) =>
    rank(left) - rank(right)
      || (watchInstant(right.addedAt) ?? 0) - (watchInstant(left.addedAt) ?? 0));
}

export function InstalledWatchList({ watches, showEmpty = true }) {
  if (watches.length === 0) {
    if (!showEmpty) return null;
    return html`<div class="privacy-empty-state">
      <strong>${t("content.watches.installed.emptyTitle")}</strong>
      <span>${t("content.watches.installed.emptyBody")}</span>
    </div>`;
  }
  return html`<ul class="privacy-conversation-list privacy-subscription-list">
    ${orderedInstalledWatches(watches).map((watch) => {
      const href = watchPageHref(watch.id);
      const firings = Number.isFinite(watch.firings) ? watch.firings : 0;
      const verdictMark = watchVerdictMark(watch);
      const needsDecision = watchNeedsDecision(watch);
      return html`<li key=${watch.id}>
        <a
          class=${needsDecision ? "privacy-conversation-row watch-row-needs-decision" : "privacy-conversation-row"}
          href=${href}
          onClick=${plainNavigation(href)}
        >
          <span class="privacy-conversation-main">
            <strong>${installedWatchTitle(watch)}</strong>
            ${installedWatchLabel(watch) && installedWatchRequest(watch)
              ? html`<span class="watch-row-request">${installedWatchRequest(watch)}</span>`
              : null}
            <span>${firings === 1 ? t("content.watches.installed.firingOne", { name: watch.name, count: firings }) : t("content.watches.installed.firingMany", { name: watch.name, count: firings })}</span>
            <span class="watch-row-indicators">
              <span class="watch-indicator"><${CallerMark}
                caller=${{ externalAgent: watchDisclosure(watch)?.externalAgent ?? {} }}
                size=${12} class="privacy-feed-device"
              /><span>${watchAskedBy(watch)}</span></span>
              <span class="watch-indicator">${watchDeliveryLabel(watch)}</span>
              ${verdictMark
                ? // Only a verdict there is something to do about, and
                  // coloured, because the point of it is to be seen among rows
                  // that are fine. The uncoloured indicators beside it are
                  // facts about the watch; this is the one that asks for
                  // something.
                  html`<span class="watch-indicator is-verdict">${verdictMark.label}</span>`
                : null}
            </span>
            ${verdictMark
              ? // The numbers, on the row rather than in a tooltip. The label
                // alone is an adjective, and an operator cannot act on an
                // adjective — nor hover one on a phone.
                html`<span class="watch-verdict-because">${verdictMark.because}</span>`
              : null}
          </span>
          <span class="privacy-conversation-meta">
            ${t("content.watches.installed.addedRelative", { ago: formatPrivacyRelativeDate(watchInstant(watch.addedAt)) })}
          </span>
          ${needsDecision
            ? html`<${WatchNeedsApprovalMark} change=${watchPendingInstructionChange(watch) !== null} />`
            : html`<span class=${`privacy-item-status ${displayedWatchStatus(watch).tone}`}>
                ${displayedWatchStatus(watch).label}
              </span>`}
        </a>
      </li>`;
    })}
  </ul>`;
}

/**
 * The documents the runtime read to decide this firing, each a link to it.
 *
 * Absent rather than empty for a firing with nothing behind it — a clock
 * reaching a boundary, a row arriving — where a "no documents" line would
 * read as something missing rather than as the watch working as asked. Also
 * absent for a firing recorded before the journal kept them, which is the same
 * absence to a reader: neither can be shown anything.
 */
function firingEvidence(firing) {
  const documents = Array.isArray(firing.documents) ? firing.documents : [];
  if (documents.length === 0) return null;
  return html`<div class="watch-firing-evidence is-flat">
    ${documents.map(
      (document) =>
        html`<${DocChip}
          key=${document.id}
          documentId=${document.id}
          title=${document.title}
          sourceId=${document.sourceId}
        />`,
    )}
  </div>`;
}

/**
 * What delivering a firing did, when it was meant to go anywhere.
 *
 * Absent for a watch that delivers nowhere, which is most of them — a firing
 * with no delivery block was never sent, and saying so would read as a failure
 * rather than as the watch doing what was asked. When there is an outcome, the
 * failing case is the one worth the ink: a notification that never arrived
 * looks exactly like a watch that never fired, and this is the only place that
 * difference is written down.
 */
function firingDeliveryLabel(firing) {
  const delivery = firing.delivery;
  if (!delivery || delivery.kind === "none") return null;
  if (delivery.delivered > 0) {
    const where = delivery.kind === "agent-wake"
      ? t("content.watches.installed.wokeAgent")
      : delivery.kind === "mcp-event"
        ? t("content.watches.installed.toldApp")
        : t("content.watches.installed.notifiedYou");
    return html`<span class="privacy-item-status success">${where}</span>`;
  }
  return html`<span class="privacy-item-status error" title=${delivery.error ?? ""}>
    ${delivery.error ? t("content.watches.installed.notDeliveredWithError", { error: delivery.error }) : t("content.watches.delivery.stateGaveUp")}
  </span>`;
}

/**
 * One list of firings, from the two records that each hold half of one.
 *
 * The runtime records what the watch *caught*; the record that authorises its
 * egress records what it actually *sent*. Those are the same events seen from
 * two sides, so one firing earns one row, carrying whichever halves exist.
 *
 * The join is `seq`, the journal event a firing happened on. A sequence names a
 * *set* of firings rather than one — a broadcast arm re-judges every live cell
 * on the same tick — and what tells those apart in the runtime, the node and
 * key that fired, is not on this wire. So a sequence is read as a queue: each
 * caught firing takes the next sent record still unclaimed at that sequence,
 * and no record is handed to two rows.
 *
 * A sent firing nothing claims still gets a row of its own rather than being
 * dropped: it is a record written before the runtime stamped its identity, or
 * one whose caught half is older than the page this screen holds, and losing it
 * would understate what left the machine.
 *
 * Newest first, across both halves — the question a ledger is read to answer is
 * what the watch has said lately.
 */
export function mergeWatchFirings(firings, egress = []) {
  const bySeq = new Map();
  for (const firing of egress) {
    if (!Number.isFinite(firing.seq)) continue;
    const queue = bySeq.get(firing.seq);
    if (queue) queue.push(firing);
    else bySeq.set(firing.seq, [firing]);
  }
  const claimed = new Set();
  const occurrences = new Map();
  const rows = firings.map((firing) => {
    const match = (Number.isFinite(firing.seq) ? bySeq.get(firing.seq)?.shift() : null) ?? null;
    if (match) claimed.add(match.id);
    // A sequence can hold more than one row, so the key names which of them
    // this is. Position would do it too, but position moves when a firing
    // arrives and every row below would be re-keyed.
    const occurrence = occurrences.get(firing.seq) ?? 0;
    occurrences.set(firing.seq, occurrence + 1);
    return {
      key: occurrence === 0 ? `seq:${firing.seq}` : `seq:${firing.seq}#${occurrence}`,
      firing,
      sent: match,
    };
  });
  const orphans = egress
    .filter((firing) => !claimed.has(firing.id))
    .map((firing) => ({ key: `sent:${firing.id}`, firing: null, sent: firing }));
  return [...rows, ...orphans]
    .map((row, index) => ({ row, index, at: firingRowInstant(row) }))
    .sort((left, right) => {
      if (left.at === null || right.at === null) {
        // A row with no usable instant cannot be placed among the dated ones,
        // so it keeps the order it arrived in, below them.
        if (left.at === right.at) return left.index - right.index;
        return left.at === null ? 1 : -1;
      }
      if (right.at !== left.at) return right.at - left.at;
      // Two firings on the same instant are ordered by the journal sequence,
      // which is what the runtime increments per event.
      const seq = (entry) => (Number.isFinite(entry.row.firing?.seq) ? entry.row.firing.seq : null);
      if (seq(left) !== null && seq(right) !== null && seq(left) !== seq(right)) {
        return seq(right) - seq(left);
      }
      return left.index - right.index;
    })
    .map((entry) => entry.row);
}

/**
 * When a row happened, whichever half of it this build has, in epoch
 * milliseconds.
 *
 * A caught firing is stamped with the moment the watch spoke, as an instant in
 * text; a sent one with the moment the wake was written, as a number. Both come
 * from the same clock, so once they are the same kind of value a row with only
 * one of them still sits in its right place among the rest.
 */
function firingRowInstant(row) {
  if (row.firing) return watchInstant(row.firing.noticedAt ?? row.firing.firedAt);
  const sent = row.sent.createdAt ?? row.sent.firedAt;
  return Number.isFinite(sent) ? sent : null;
}

/**
 * Who paused a paused watch, when the gateway says: the owner and the agent
 * can each pause one, and the page should say which. Null otherwise.
 */
export function watchPausedByLabel(watch, agentName = null) {
  if (watch?.status !== "paused") return null;
  if (watch.pausedBy === "owner") return t("watches.status.pausedByOwner");
  if (watch.pausedBy === "agent") return t("watches.status.pausedByAgent", { agent: agentName ?? t("watches.settings.theAgent") });
  return null;
}

/**
 * Why one firing matched, in the owner's terms, from what the firing already
 * records: the first document the watch read for it, when Omnesis saw that
 * change (`noticedAt`, the instant of the update that matched), and what the
 * watch looks for. The runtime keeps no matched phrase, so none is claimed.
 * Null when there is neither a document nor a condition to name.
 */
export function watchMatchReason(firing, condition = null) {
  if (!firing) return null;
  const first = Array.isArray(firing.documents) ? firing.documents[0] : null;
  const document = typeof first?.title === "string" && first.title.trim() ? first.title.trim() : null;
  const at = watchInstant(firing.noticedAt) ?? watchInstant(firing.firedAt);
  const looksFor = typeof condition === "string" && condition.trim() ? condition.trim() : null;
  if (!document && !looksFor) return null;
  return { document, at, condition: looksFor };
}

function WatchMatchReason({ firing, condition }) {
  const reason = watchMatchReason(firing, condition);
  if (!reason) return null;
  return html`<p class="watch-match-reason">
    ${reason.document
      ? html`<span>${t("watches.match.matched")} <q class="watch-match-document">${reason.document}</q>${reason.at !== null
          ? html` <span class="watch-match-when">${t("watches.match.at", { time: formatPrivacyTimeOfDay(reason.at) })}</span>`
          : null}</span>`
      : null}
    ${reason.condition ? html`<span class="watch-match-condition">${t("watches.match.looksFor", { condition: reason.condition })}</span>` : null}
  </p>`;
}

/**
 * Where one row of the Activity list opens: the firing's own page when the
 * firing was sent anywhere (it has a record), else the moment it happened on
 * the Technical tab. Null for a row with neither. `recordId` is the record
 * that authorised the watch, which keeps the firing's page readable after the
 * watch is removed.
 */
export function watchFiringRowHref(watchId, row, recordId = null) {
  if (row.sent?.id) return watchFiringPageHref(watchId, row.sent.id, recordId);
  if (Number.isFinite(row.firing?.seq)) return watchTechnicalHref(watchId, row.firing.seq);
  return null;
}

/**
 * One match: what made it fire, when, and what became of it, in the same
 * words the firing's own page and the page header use. The whole row opens
 * the firing; the documents inside it stay their own links.
 */
function WatchFiringRow({ watchId, recordId = null, row, condition = null, deliveryState = null, delivers = false, route = null, app = null, onOpenDelivery = null }) {
  const { firing, sent } = row;
  const at = firingRowInstant(row);
  const href = watchFiringRowHref(watchId, row, recordId);
  const evidence = firing ? firingEvidence(firing) : null;
  // The app's receipt, from the watch's list of its latest firings or the
  // runtime's own record of the firing, read in the same words as the firing's
  // page; an older gateway has neither, and the row falls back to what was sent.
  const record = deliveryState ?? runtimeFiringDeliveryRecord(firing);
  const status = record ? firingDeliveryStatus(record, { route, app }) : null;
  const missingReceipt = delivers && !status && (!firing?.delivery || firing.delivery.kind === "none") && !sent;
  const delivery = status
    ? html`<span class=${`privacy-item-status ${status.tone}`} title=${status.detail}>${status.label}</span>`
    : firing?.delivery && firing.delivery.kind !== "none"
      ? firingDeliveryLabel(firing)
      : sent
        ? html`<span class="privacy-item-status muted">${firingDeliveryStatusLabel(sent.deliveryStatus ?? sent.status)}</span>`
        : html`<span class="watch-match-delivery-note">${delivers ? t("watches.delivery.unconfirmed") : t("content.watches.installed.recordedOnly")}</span>`;
  const when = html`<time datetime=${privacyDateTimeAttribute(at)} title=${formatPrivacyDate(at)}>${formatPrivacyDate(at)}</time>`;
  return html`<li class=${`privacy-subscription-firing-row watch-match-row${href ? " is-link" : ""}`}>
    <div class="watch-match-main">
      ${evidence ?? html`<p class="watch-match-subject">${firing?.forced
        ? t("content.watches.installed.testFiring")
        : firing ? t("content.watches.installed.conditionMet") : t("content.watches.installed.sentToIntegration")}</p>`}
      <div class="watch-match-meta">
        ${href
          ? html`<a class="watch-match-open" href=${href} onClick=${plainNavigation(href)}
              aria-label=${t("content.watches.installed.openFiringAt", { time: formatPrivacyDate(at) })}>${when}</a>`
          : when}
        ${firing?.forced ? html`<span class="privacy-item-status muted">${t("content.watches.installed.byHand")}</span>` : null}
        ${delivery}
      </div>
      <${WatchMatchReason} firing=${firing} condition=${condition} />
      ${status?.tone === "warning" && status.detail ? html`<p class="watch-match-delivery-help">${status.detail}</p>` : null}
      ${missingReceipt ? html`<p class="watch-match-delivery-help">${t("watches.delivery.missingReceipt")}</p>` : null}
      ${missingReceipt && onOpenDelivery
        ? html`<button type="button" class="btn-secondary watch-firing-record" onClick=${onOpenDelivery}>${t("watches.delivery.settings")}</button>`
        : null}
    </div>
    ${href ? html`<span class="privacy-row-chevron" aria-hidden="true">›</span>` : null}
  </li>`;
}

/** The agent a watch's disclosure names, in a sentence; null for the owner's own watch. */
function watchAgentName(disclosure) {
  if (!disclosure) return null;
  return disclosure.externalAgent
    ? externalAgentNarrativeName({ externalAgent: disclosure.externalAgent })
    : disclosure.integrationName ?? null;
}

/**
 * The connected app a watch's firings go to, by the name its connection has
 * in Access ("Claude Code 5"), else the agent's name; null for the owner's own
 * watch.
 */
export function watchAppName(disclosure) {
  if (!disclosure) return null;
  return externalAgentConnectionName({ externalAgent: disclosure.externalAgent ?? {} })
    ?? watchAgentName(disclosure);
}

/**
 * A new watch an agent asked for, at the top of its page while the owner has
 * not decided: the same two answers the request's own page offers, and a link
 * to that page for the whole request.
 */
function WatchApprovalDecisionCard({ agentName, approvalId, busy, error, onApprove, onDeny, stepUp = false }) {
  const href = `/portal/watches/approvals/${encodeURIComponent(approvalId)}`;
  return html`<section class="watch-decision" aria-labelledby="watch-decision-new-title">
    <header class="watch-decision-head">
      <${WatchNeedsApprovalMark} />
      <h2 id="watch-decision-new-title">${t("watches.decision.newTitle", { agent: agentName ?? t("watches.settings.theAgent") })}</h2>
      <p class="watch-decision-lede">${t("watches.decision.newLede")}</p>
    </header>
    <div class="watch-decision-actions">
      <button type="button" class="btn-primary" disabled=${Boolean(busy)} onClick=${onApprove}>
        ${watchApproveLabel({ busy: busy === "approve", stepUp })}
      </button>
      <button type="button" class="btn-secondary" disabled=${Boolean(busy)} onClick=${onDeny}>
        ${busy === "deny" ? t("watches.decision.declining") : t("watches.decision.deny")}
      </button>
      <a class="watch-link" href=${href} onClick=${plainNavigation(href)}>${t("watches.decision.fullRequest")}</a>
    </div>
    ${error ? html`<p class="access-error" role="alert">${error}</p>` : null}
  </section>`;
}

/** The watch's management actions that are not its pause: revoke, delete the record, remove. */
function watchManageItems({ disclosure, onRevoke, onPurge, onRemove }) {
  const items = [];
  if (onRevoke && disclosure && canRevokePrivacySubscription(disclosure.status)) {
    items.push({ label: t("watches.manage.revoke"), onSelect: onRevoke });
  }
  if (onPurge && disclosure && canPurgePrivacySubscription(disclosure.status)) {
    items.push({ label: t("watches.manage.purge"), onSelect: onPurge, danger: true });
  }
  if (onRemove) items.push({ label: t("watches.manage.remove"), onSelect: onRemove, danger: true });
  return items;
}

export function InstalledWatchDetail({
  watch,
  firings,
  firingsLoading = false,
  firingsError = null,
  error = null,
  onRemove,
  onRestamp = null,
  restamping = false,
  restampNotice = null,
  restampError = null,
  restampDiagnostics = [],
  // The egress ledger of the record that authorised this watch, when it has
  // one. Read separately because it comes from a different store, then folded
  // into the one list below: a firing that was caught and a firing that was
  // sent are the same event, and the reader is owed one row for it.
  egress = [],
  egressLoading = false,
  egressError = null,
  onRevoke = null,
  onPurge = null,
  // The owner pausing or resuming the watch; the route passes it only where
  // the gateway offers it (see supportsWatchOwnerPause).
  onTogglePause = null,
  pausing = false,
  // The page's one read of the watch's instructions (useWatchInstructions),
  // shared by the decision at the top and the row in Delivery settings.
  instructions = null,
  // A new watch's decision, taken from its own page.
  onDecideWatch = null,
  decidingWatch = null,
  // Approving the watch asks for the passkey here, so the button says so.
  approvalStepUp = false,
  decideWatchError = null,
  tab = "activity",
  // The journal event the Technical tab has selected, from the address.
  seq = null,
  onSelectTab = () => {},
  // A connected app's watch: its route, latest firings and Send test.
  onTestRoute = null,
  routeTesting = false,
  routeTest = null,
  routeTestError = null,
  // Re-read the watch once its own hook changes, so the route line follows.
  onHookChanged = () => {},
}) {
  const pushDelivery = installedWatchDelivery(watch);
  const disclosure = watchDisclosure(watch);
  const agentName = watchAgentName(disclosure);
  const addedAt = watchInstant(watch.addedAt);
  const drifted = isDriftedWatch(watch);
  const changedEntries = drifted ? watchDriftEntries(watch) : null;
  const inlineDiagnostics = restampDiagnostics.length > 0
    ? watchDiagnosticsList(restampDiagnostics)
    : drifted && watch.drift?.validates === false
      ? watchDiagnosticsList(watch.drift.diagnostics)
      : [];
  const restampLabel = restamping
    ? t("content.watches.restamping")
    : isSurfaceReviewWatch(watch)
      ? "Accept & resume"
      : "Re-stamp";
  const rows = mergeWatchFirings(firings, egress);
  const app = watchAppName(disclosure);
  const route = watch.delivery ? watchRouteSummary(watch.delivery.route, app) : null;
  const deliveryStates = new Map((watch.delivery?.firings ?? []).map((firing) => [firing.firingId, firing]));
  const status = displayedWatchStatus(watch);
  const canPause = Boolean(onTogglePause) && watchPausable(watch) && disclosure?.status !== "pending_approval";
  const manageItems = watchManageItems({ disclosure, onRevoke, onPurge, onRemove });
  const approvalId = disclosure?.status === "pending_approval" ? disclosure.approval?.id ?? null : null;
  const auditHref = disclosure ? watchAuditHref(watch.id) : null;
  return html`<div class="privacy-conversation-detail privacy-subscription-detail">
    <header class="privacy-detail-header watch-detail-header">
      <div>
        <h1>${installedWatchTitle(watch)}</h1>
        ${installedWatchLabel(watch) && installedWatchRequest(watch)
          ? html`<p class="watch-detail-request">${installedWatchRequest(watch)}</p>`
          : null}
        <div class="watch-detail-meta">
          <span class="watch-detail-caller"><${CallerMark} caller=${{ externalAgent: disclosure?.externalAgent ?? {} }} size=${14} />${watchAskedBy(watch)}</span>
          ${route ? html`<span class=${`watch-route-state ${route.tone}`}>${route.label}</span>` : html`<span>${watchDeliveryLabel(watch)}</span>`}
          <span>${t("content.watches.installed.added", { ago: formatPrivacyRelativeDate(addedAt) })}</span>
          ${auditHref
            ? html`<a class="watch-link" href=${auditHref} onClick=${plainNavigation(auditHref)}>${t("content.watches.seeInAudit")}</a>`
            : null}
        </div>
      </div>
      <div class="watch-detail-controls">
        <span class=${`watch-detail-status ${status.tone}`}>
          <span class="watch-setting-dot" aria-hidden="true"></span>${watchPausedByLabel(watch, agentName) ?? status.label}
        </span>
        ${canPause
          ? html`<button type="button" class="btn-secondary watch-pause-button" disabled=${pausing} onClick=${onTogglePause}>
              ${watch.status === "paused"
                ? pausing ? t("watches.manage.resuming") : t("watches.manage.resume")
                : pausing ? t("watches.manage.pausing") : t("watches.manage.pause")}
            </button>`
          : null}
        ${manageItems.length > 0
          ? html`<${RowActionMenu} items=${manageItems} label=${t("watches.manage.more")} />`
          : null}
      </div>
    </header>
    ${approvalId && onDecideWatch
      ? html`<${WatchApprovalDecisionCard} agentName=${agentName} approvalId=${approvalId}
          busy=${decidingWatch} error=${decideWatchError}
          stepUp=${approvalStepUp}
          onApprove=${() => onDecideWatch(approvalId, "approve")} onDeny=${() => onDecideWatch(approvalId, "deny")} />`
      : null}
    <${WatchInstructionChangeCard} agentName=${agentName ?? t("watches.settings.theAgent")} instructions=${instructions} />
    ${watch.note || drifted
      ? html`<div class=${`privacy-banner warning${drifted ? " watch-drift-banner" : ""}`}>
          <div class="watch-drift-banner-body">
            <p class="watch-drift-banner-text">
              ${installedWatchStatusLabel(watch.status)}${watch.note ? `: ${watch.note}` : ""}
            </p>
            ${changedEntries && changedEntries.length > 0
              ? html`<div class="watch-drift-context">
                  <span>${t("content.watches.installed.changedSurface")}</span>
                  <ul class="watch-drift-changes">
                    ${changedEntries.map(
                      (entry, index) => html`<li key=${`${entry.kind}:${entry.target ?? ""}:${entry.field ?? ""}:${index}`}>
                        ${entry.label}
                      </li>`,
                    )}
                  </ul>
                </div>`
              : null}
            ${restampError
              ? html`<p class="watch-drift-refusal" role="alert">${restampError}</p>`
              : null}
            ${inlineDiagnostics.length > 0
              ? html`<ul class="watch-drift-diagnostics" role="alert">
                  ${inlineDiagnostics.map(
                    (diagnostic, index) => html`<li key=${`${diagnostic.code}:${index}`}>
                      ${diagnostic.code ? html`<code>${diagnostic.code}</code>${" "}` : null}${diagnostic.message}
                    </li>`,
                  )}
                </ul>`
              : null}
          </div>
          ${drifted && onRestamp
            ? html`<div class="watch-drift-banner-actions">
                <button
                  type="button"
                  class="btn-primary"
                  disabled=${restamping}
                  onClick=${onRestamp}
                >
                  ${restampLabel}
                </button>
              </div>`
            : null}
        </div>`
      : restampNotice
        ? html`<div class="privacy-banner success" role="status">${restampNotice}</div>`
        : null}
    ${error ? html`<div class="privacy-banner error" role="alert">${error}</div>` : null}
    <${TabBar} tabs=${[
        { key: "activity", label: t("content.watches.tabs.activity") },
        { key: "instructions", label: t("content.watches.tabs.instructions") },
        { key: "delivery", label: t("content.watches.tabs.delivery") },
        { key: "technical", label: t("content.watches.tabs.technical") },
      ]}
      active=${tab} onSelect=${onSelectTab} label=${t("content.watches.tabs.label")} />
    ${tab === "activity" ? html`
      <section class="privacy-section watch-firings">
        <header class="privacy-section-head privacy-section-head--count"><h2>${t("content.watches.installed.matchesHeading")}</h2><span>${rows.length}</span></header>
        ${firingsError ? html`<div class="privacy-banner error" role="alert">${t("content.watches.installed.firingsFailed", { error: firingsError })}</div>` : null}
        ${egressError ? html`<div class="privacy-banner error" role="alert">${t("content.watches.installed.egressFailed", { error: egressError })}</div>` : null}
        ${firingsLoading || egressLoading ? html`<${Loading} label=${t("content.watches.installed.loadingFirings")} />`
          : rows.length ? html`<ol class="watch-match-list">${rows.map((row) => html`<${WatchFiringRow}
              key=${row.key} watchId=${watch.id} recordId=${disclosure?.subscriptionId ?? null} row=${row}
              condition=${disclosure?.interpretation || installedWatchRequest(watch)}
              deliveryState=${deliveryStates.get(row.sent?.id) ?? null}
              route=${watchDeliveryRoute(watch.delivery)} app=${app}
              delivers=${pushDelivery.delivers || Boolean(watch.delivery)} onOpenDelivery=${() => onSelectTab("delivery")} />`)}</ol>`
          : firingsError || egressError ? null : html`<div class="watch-matches-empty"><strong>${t("content.watches.installed.noMatchesTitle")}</strong><p>${t("content.watches.installed.noMatchesBody")}</p></div>`}
      </section>
    ` : tab === "instructions" ? html`<${WatchInstructionsTab} watch=${watch} disclosure=${disclosure}
        instructions=${instructions} agentName=${app ?? agentName} />`
      : tab === "technical" ? html`<${WatchTechnicalView} watchId=${watch.id} seq=${seq} compileRunId=${watch.compileRunId ?? null} />`
      : html`<${WatchSettingsView} watch=${watch} pushDelivery=${pushDelivery} disclosure=${disclosure}
        agentName=${agentName} onHookChanged=${onHookChanged} app=${app}
        onTestRoute=${onTestRoute} routeTesting=${routeTesting} routeTest=${routeTest} routeTestError=${routeTestError} />`}
  </div>`;
}

/**
 * One installed watch's screen.
 *
 * The watch itself arrives already read: deciding which family of watch an id
 * names is what fetched it, and asking the runtime a second question it has
 * already answered would be a round trip for nothing. The firings are this
 * screen's own read — the listing counts them and carries none.
 */
export function InstalledWatchRoute({ watch, tab = "activity", seq = null }) {
  const [currentWatch, setCurrentWatch] = useState(watch);
  const [firings, setFirings] = useState([]);
  const [firingsLoading, setFiringsLoading] = useState(true);
  const [firingsError, setFiringsError] = useState(null);
  const [error, setError] = useState(null);
  const [restamping, setRestamping] = useState(false);
  const [restampNotice, setRestampNotice] = useState(null);
  const [restampError, setRestampError] = useState(null);
  const [restampDiagnostics, setRestampDiagnostics] = useState([]);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [egress, setEgress] = useState([]);
  const [egressLoading, setEgressLoading] = useState(false);
  const [egressError, setEgressError] = useState(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [routeTesting, setRouteTesting] = useState(false);
  const [routeTest, setRouteTest] = useState(null);
  const [routeTestError, setRouteTestError] = useState(null);
  // A generation guard belongs to the read it guards: it may only discard a
  // result of its own read. These two start together on mount, so each carries
  // its own counter.
  const firingsGeneration = useRef(0);
  const egressGeneration = useRef(0);
  // A removal navigates on success, which is a thing to do only while this
  // screen is still the one on display.
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => {
    setCurrentWatch(watch);
    setRestampNotice(null);
    setRestampError(null);
    setRestampDiagnostics([]);
  }, [watch]);
  const [pausing, setPausing] = useState(false);
  // Pause and Resume show once `/status` says the gateway serves them, and go
  // again if the route answers 404 anyway.
  const [ownerPause, setOwnerPause] = useState(false);
  const [decidingWatch, setDecidingWatch] = useState(null);
  const [decideWatchError, setDecideWatchError] = useState(null);
  const watchId = currentWatch.id;
  const disclosure = watchDisclosure(currentWatch);
  const subscriptionId = disclosure?.subscriptionId ?? null;
  // A decided change alters what the list and the sidebar count, so the watch
  // is read again for its announced pending change.
  const instructions = useWatchInstructions(watchId, { onDecided: () => rereadWatch() });
  const approvalStepUp = useWatchApprovalStepUp(disclosure?.status === "pending_approval");

  useEffect(() => {
    let live = true;
    getStatus()
      .then((status) => {
        if (live) setOwnerPause(supportsWatchOwnerPause(status?.capabilities));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const current = ++firingsGeneration.current;
    setFiringsLoading(true);
    setFiringsError(null);
    listWatchV2Firings(watchId)
      .then((payload) => {
        if (firingsGeneration.current !== current) return;
        const items = privacyCollection(payload, "firings");
        if (!items) throw new Error("Firing history response was incomplete.");
        // Newest first, so the most recent thing a watch said is the first
        // thing read. The runtime returns them in the order they happened.
        setFirings([...items].reverse());
      })
      .catch((err) => {
        if (firingsGeneration.current === current) setFiringsError(errorMessage(err));
      })
      .finally(() => {
        if (firingsGeneration.current === current) setFiringsLoading(false);
      });
    return () => {
      if (firingsGeneration.current === current) firingsGeneration.current += 1;
    };
  }, [watchId]);

  /**
   * Everything this watch has actually sent, when it wakes an agent.
   *
   * A separate read because it comes from a separate store — the record that
   * authorises the egress, not the runtime that evaluates the watch. What each
   * one holds is half of the same firing, and the screen folds them back into
   * one row apiece.
   */
  useEffect(() => {
    if (!subscriptionId) {
      setEgress([]);
      setEgressError(null);
      return undefined;
    }
    const current = ++egressGeneration.current;
    setEgressLoading(true);
    setEgressError(null);
    listPrivacySubscriptionFirings(subscriptionId)
      .then((payload) => {
        if (egressGeneration.current !== current) return;
        setEgress(privacyCollection(payload, "firings") ?? []);
      })
      .catch((err) => {
        if (egressGeneration.current === current) setEgressError(errorMessage(err));
      })
      .finally(() => {
        if (egressGeneration.current === current) setEgressLoading(false);
      });
    return () => {
      if (egressGeneration.current === current) egressGeneration.current += 1;
    };
  }, [subscriptionId]);

  async function testRoute() {
    setRouteTesting(true);
    setRouteTest(null);
    setRouteTestError(null);
    try {
      const payload = await testWatchV2Route(watchId);
      if (!mounted.current) return;
      setRouteTest(payload?.test ?? null);
    } catch (err) {
      if (mounted.current) setRouteTestError(errorMessage(err));
    } finally {
      if (mounted.current) setRouteTesting(false);
    }
    // The test may have resumed a suspended webhook or found it gone.
    await rereadWatch();
  }

  // Re-reads the watch so its route line is current. A failed re-read leaves
  // the page as it was.
  async function rereadWatch() {
    try {
      const refreshed = await getWatchV2Watch(watchId);
      if (mounted.current && refreshed?.watch) setCurrentWatch(refreshed.watch);
    } catch {
      // The next load shows the current route.
    }
  }

  async function togglePause() {
    if (pausing) return;
    setPausing(true);
    setError(null);
    try {
      const payload = currentWatch.status === "paused"
        ? await resumeWatchV2Watch(watchId)
        : await pauseWatchV2Watch(watchId);
      if (!mounted.current) return;
      const updated = installedWatchDocument(payload);
      if (updated) setCurrentWatch(updated);
      else await rereadWatch();
    } catch (err) {
      if (!mounted.current) return;
      if (err?.status === 404) setOwnerPause(false);
      else setError(err?.serverMessage ?? errorMessage(err));
    } finally {
      if (mounted.current) setPausing(false);
    }
  }

  async function decideWatch(approvalId, action) {
    if (decidingWatch) return;
    setDecidingWatch(action);
    setDecideWatchError(null);
    try {
      const resolved = await resolveSubscriptionApprovalRequest(approvalId, action, undefined, {
        stepUpAnnounced: action === "approve" && approvalStepUp,
      });
      if (!mounted.current) return;
      if (resolved.status === "denied") {
        navigate("/portal/watches");
        return;
      }
      if (resolved.status === "approved" && approvalClaudeTask(resolved)?.awaitingOwner) {
        setDecideWatchError(t("watches.decision.taskUnconfirmed"));
      }
      await rereadWatch();
    } catch (err) {
      if (mounted.current) setDecideWatchError(errorMessage(err));
    } finally {
      if (mounted.current) setDecidingWatch(null);
    }
  }

  async function revoke() {
    if (!subscriptionId) return;
    setConfirmRevoke(false);
    setError(null);
    try {
      await revokePrivacySubscriptionRequest(subscriptionId);
      // The record this page reads is now terminal, and the page renders it
      // from the watch it was handed. Re-reading from the list is the honest
      // refresh: patching a status this screen did not compute would state a
      // fact nothing verified.
      navigate("/portal/watches");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function purge() {
    if (!subscriptionId) return;
    setConfirmPurge(false);
    setError(null);
    try {
      await purgePrivacySubscription(subscriptionId);
      navigate("/portal/watches");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function restamp() {
    if (restamping) return;
    setRestamping(true);
    setRestampNotice(null);
    setRestampError(null);
    setRestampDiagnostics([]);
    try {
      const payload = await restampWatchV2Watch(watchId);
      if (!mounted.current) return;
      const updated = installedWatchDocument(payload)
        ?? installedWatchDocument(await getWatchV2Watch(watchId));
      if (!mounted.current) return;
      if (updated) {
        setCurrentWatch(updated);
      }
      if (payload?.resumed !== false && !updated?.note) {
        setRestampNotice(t("content.watches.installed.restampedNotice"));
      }
    } catch (err) {
      if (!mounted.current) return;
      setRestampError(err?.serverMessage ?? errorMessage(err));
      setRestampDiagnostics(watchDiagnosticsList(err?.diagnostics));
    } finally {
      if (mounted.current) setRestamping(false);
    }
  }

  async function remove() {
    if (removing) return;
    setRemoving(true);
    setError(null);
    try {
      await deleteWatchV2Watch(watchId);
      if (mounted.current) navigate("/portal/watches");
    } catch (err) {
      if (mounted.current) {
        setError(errorMessage(err));
        setRemoving(false);
        setConfirmRemove(false);
      }
    }
  }

  // Each tab is an address, so a refresh or a shared link opens the same tab,
  // and the browser's back button steps back through the tabs.
  const selectTab = (next) => navigate(watchPageHref(watchId, next));

  return html`<div class="privacy-view">
    <${WatchBreadcrumbs} trail=${[{ label: installedWatchTitle(currentWatch) }]} />
    <${InstalledWatchDetail}
      tab=${tab}
      seq=${seq}
      onSelectTab=${selectTab}
      watch=${currentWatch}
      firings=${firings}
      firingsLoading=${firingsLoading}
      firingsError=${firingsError}
      error=${error}
      onRestamp=${restamp}
      restamping=${restamping}
      restampNotice=${restampNotice}
      restampError=${restampError}
      restampDiagnostics=${restampDiagnostics}
      onRemove=${() => setConfirmRemove(true)}
      egress=${egress}
      egressLoading=${egressLoading}
      egressError=${egressError}
      onRevoke=${subscriptionId ? () => setConfirmRevoke(true) : null}
      onPurge=${subscriptionId ? () => setConfirmPurge(true) : null}
      onTestRoute=${testRoute}
      routeTesting=${routeTesting}
      routeTest=${routeTest}
      routeTestError=${routeTestError}
      onHookChanged=${rereadWatch}
      onTogglePause=${ownerPause ? togglePause : null}
      pausing=${pausing}
      instructions=${instructions}
      onDecideWatch=${decideWatch}
      decidingWatch=${decidingWatch}
      decideWatchError=${decideWatchError}
      approvalStepUp=${approvalStepUp}
    />
    <${ConfirmModal}
      open=${confirmRevoke}
      title=${t("content.watches.installed.revokeTitle")}
      body=${t("content.watches.installed.revokeBody")}
      confirmLabel=${t("content.watches.installed.revokeConfirm")}
      onConfirm=${revoke}
      onCancel=${() => setConfirmRevoke(false)}
    />
    <${ConfirmModal}
      open=${confirmPurge}
      title=${t("content.watches.installed.purgeTitle")}
      body=${t("content.watches.installed.purgeBody")}
      confirmLabel=${t("content.watches.installed.purgeConfirm")}
      destructive=${true}
      onConfirm=${purge}
      onCancel=${() => setConfirmPurge(false)}
    />
    <${ConfirmModal}
      open=${confirmRemove}
      title=${t("content.watches.installed.removeTitle")}
      body=${t("content.watches.installed.removeBody")}
      confirmLabel=${removing ? t("content.watches.installed.removing") : t("content.watches.hook.remove")}
      destructive=${true}
      onConfirm=${remove}
      onCancel=${() => { if (!removing) setConfirmRemove(false); }}
    />
  </div>`;
}
