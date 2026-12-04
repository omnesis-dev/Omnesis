// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A watch's activity and delivery configuration, with one ledger per firing. */

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { TabBar } from "../../components/tab-bar.js";
import { useEffect, useRef, useState } from "preact/hooks";

import {
  deleteWatchV2Watch,
  getWatchV2Watch,
  listPrivacySubscriptionFirings,
  listWatchV2Firings,
  restampWatchV2Watch,
  testWatchV2Route,
} from "../../api.js";
import { WatchDeliverySection, firingStateChip, firingStateDetail, watchRouteSummary } from "./delivery.js";
import { CallerMark } from "../audit/shared.js";
import { purgePrivacySubscription, revokePrivacySubscriptionRequest } from "./revoke.js";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { DocChip } from "../../components/doc-chip.js";
import { Loading } from "../../components/loading.js";
import { navigate } from "../../lib/router.js";
import { watchDebugHref } from "../../lib/watch-trace.js";
import {
  errorMessage,
  formatPrivacyDate,
  formatPrivacyRelativeDate,
  privacyCollection,
  privacyDateTimeAttribute,
} from "../shared/privacy-vocabulary.js";
import {
  canPurgePrivacySubscription,
  canRevokePrivacySubscription,
  firingDeliveryStatusLabel,
  installedWatchDelivery,
  installedWatchDocument,
  installedWatchStatusLabel,
  installedWatchSummary,
  isDriftedWatch,
  isSurfaceReviewWatch,
  subscriptionFiringHref,
  watchAskedBy,
  watchDeliveryLabel,
  watchDiagnosticsList,
  displayedWatchStatus,
  watchDisclosure,
  watchDriftEntries,
  watchInstant,
  watchInstantsAgree,
  watchVerdictMark,
} from "./vocabulary.js";

/**
 * A watch id is an opaque string from a store that never promised it would be
 * path-safe, so it is encoded rather than interpolated.
 */
function installedWatchHref(watchId) {
  return `/portal/watches/${encodeURIComponent(watchId)}`;
}

/** Needs attention first; within each state show the newest watch first. */
const WATCH_STATUS_RANK = { paused: 0, active: 1, retired: 2 };

export function orderedInstalledWatches(watches) {
  return [...watches].sort((left, right) => {
    const rank = (watch) => WATCH_STATUS_RANK[watch.status] ?? WATCH_STATUS_RANK.retired;
    return rank(left) - rank(right)
      || (watchInstant(right.addedAt) ?? 0) - (watchInstant(left.addedAt) ?? 0);
  });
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
      const href = installedWatchHref(watch.id);
      const firings = Number.isFinite(watch.firings) ? watch.firings : 0;
      const verdictMark = watchVerdictMark(watch);
      return html`<li key=${watch.id}>
        <a
          class="privacy-conversation-row"
          href=${href}
          onClick=${(event) => {
            event.preventDefault();
            navigate(href);
          }}
        >
          <span class="privacy-conversation-main">
            <strong>${installedWatchSummary(watch)}</strong>
            <span>${firings === 1 ? t("content.watches.installed.firingOne", { name: watch.name, count: firings }) : t("content.watches.installed.firingMany", { name: watch.name, count: firings })}</span>
            <span class="watch-row-indicators">
              <span class="watch-indicator"><${CallerMark}
                caller=${{ externalAgent: watchDisclosure(watch)?.externalAgent ?? {} }}
                size=${14} class="privacy-feed-device"
              />${watchAskedBy(watch)}</span>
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
          <span class=${`privacy-item-status ${displayedWatchStatus(watch).tone}`}>
            ${displayedWatchStatus(watch).label}
          </span>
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

/** A readable link to one recorded explanation or delivery. */
function FiringRecordLink({ label, href, presentTitle }) {
  return html`<a
    class="watch-link watch-firing-record"
    href=${href}
    title=${presentTitle}
    onClick=${(event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      navigate(href);
    }}
  >${label}</a>`;
}

/**
 * The referents a wake hands over with its instruction.
 *
 * Printed as name and value rather than folded into the sentence above: the
 * instruction is prose an operator reads, and a referent is a value they check
 * against the thing it points at. Nothing when there are none, which is most
 * watches — an empty list would read as a wake that lost them.
 */
function WatchWakeBindings({ bindings }) {
  if (!bindings || bindings.length === 0) return null;
  return html`<div>
    <p class="privacy-subscription-note">
      ${t("content.watches.installed.bindingsIntro")}
    </p>
    <dl class="watch-pane-rows is-mono">
      ${bindings.map(
        ([name, referent]) => html`<div key=${name}>
          <dt>${name}</dt>
          <dd>${referent}</dd>
        </div>`,
      )}
    </dl>
  </div>`;
}

/**
 * What this watch is allowed to say, and to whom.
 *
 * A watch that wakes an agent crosses an egress boundary, and this is the one
 * sentence that says where its firings land. The record behind it carries a
 * good deal more — its identifier, which revision of it stands, which revision
 * of the policy judged it — and none of that is on the screen: an operator
 * reading this page is asking what the watch does, and an identifier they can
 * read off the address bar is not an answer to that.
 *
 * Absent entirely for a watch that wakes nobody. There was no egress, so there
 * is nothing to disclose — an empty section would report that as something
 * missing.
 */
function WatchDisclosureSection({ disclosure, bindings = [] }) {
  if (!disclosure) return null;
  return html`<section class="privacy-section watch-disclosure">
    <header class="privacy-section-head"><h2>${t("content.watches.installed.disclosureHeading")}</h2></header>
    <p class="watch-settings-description">
      ${t("content.watches.installed.wakesLine", {
        name: disclosure.integrationName ?? t("content.watches.installed.anIntegration"),
        instruction: disclosure.instruction || t("content.watches.installed.noInstructionRecorded"),
      })}
    </p>
    <${WatchWakeBindings} bindings=${bindings} />
    <p class="privacy-subscription-note">
      ${t("content.watches.installed.disclosureBoundaryNote")}
    </p>
  </section>`;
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

/** Recorded evidence, delivery facts and the records available for one match. */
function WatchFiringRow({ watchId, row, subscriptionId, egressKnown = true, deliveryState = null, delivers = false, onOpenDelivery = null }) {
  const { firing, sent } = row;
  const at = firingRowInstant(row);
  const dated = firing?.noticedAt && !watchInstantsAgree(firing.noticedAt, firing.firedAt)
    ? formatPrivacyDate(watchInstant(firing.firedAt)) : null;
  const debugHref = Number.isFinite(firing?.seq) ? watchDebugHref(watchId, firing.seq) : null;
  const auditHref = sent && subscriptionId ? subscriptionFiringHref(subscriptionId, sent.id) : null;
  const evidence = firing ? firingEvidence(firing) : null;
  const state = deliveryState ? firingStateChip(deliveryState.state) : null;
  const missingReceipt = delivers && !state && (!firing?.delivery || firing.delivery.kind === "none") && !sent;
  const delivery = state
    ? html`<span class=${`privacy-item-status ${state.tone}`} title=${firingStateDetail(deliveryState)}>${state.label}</span>`
    : firing?.delivery && firing.delivery.kind !== "none"
      ? firingDeliveryLabel(firing)
      : sent
        ? html`<span class="privacy-item-status muted">${firingDeliveryStatusLabel(sent.deliveryStatus ?? sent.status)}</span>`
        : html`<span class="watch-match-delivery-note">${delivers ? t("watches.delivery.unconfirmed") : "Recorded only"}</span>`;
  return html`<li class="privacy-subscription-firing-row watch-match-row">
    <div class="watch-match-main">
      ${evidence ?? html`<p class="watch-match-subject">${firing?.forced ? "Test firing" : firing ? "The watch condition was met" : "Firing sent to the integration"}</p>`}
      <div class="watch-match-meta">
        <time datetime=${privacyDateTimeAttribute(at)} title=${formatPrivacyDate(at)}>${formatPrivacyDate(at)}</time>
        ${firing?.forced ? html`<span class="privacy-item-status muted">By hand</span>` : null}
        ${delivery}
        ${dated ? html`<span class="watch-firing-about">About ${dated}</span>` : null}
      </div>
      ${missingReceipt ? html`<p class="watch-match-delivery-help">${t("watches.delivery.missingReceipt")}</p>` : null}
    </div>
    <div class="watch-match-links">
      ${missingReceipt && onOpenDelivery ? html`<button type="button" class="btn-secondary watch-firing-record" onClick=${onOpenDelivery}>${t("watches.delivery.settings")}</button>` : null}
      ${debugHref ? html`<${FiringRecordLink} label="Why it matched" href=${debugHref}
        presentTitle="See why this match met the watch's condition." />` : null}
      ${subscriptionId && egressKnown && auditHref ? html`<${FiringRecordLink} label="Delivery record" href=${auditHref}
        presentTitle="See what this firing disclosed to the integration." />` : null}
    </div>
  </li>`;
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
  tab = "activity",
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
      ? t("content.watches.installed.acceptAndResume")
      : t("content.watches.installed.restamp");
  // The compile this watch came out of — its transcript is what the compiler
  // read and answered before deciding what the watch means. Null for a watch
  // added from a hand-written DSL document, and for one compiled before
  // compiles were recorded.
  const compileRunHref = watch.compileRunId
    ? `/portal/watches/compiles/${encodeURIComponent(watch.compileRunId)}`
    : null;
  const rows = mergeWatchFirings(firings, egress);
  const route = watch.delivery ? watchRouteSummary(watch.delivery.route) : null;
  const deliveryStates = new Map((watch.delivery?.firings ?? []).map((firing) => [firing.firingId, firing]));
  return html`<div class="privacy-conversation-detail privacy-subscription-detail">
    <header class="privacy-detail-header">
      <div>
        <h1>${installedWatchSummary(watch)}</h1>
        <div class="watch-detail-meta">
          <span class="watch-detail-caller"><${CallerMark} caller=${{ externalAgent: disclosure?.externalAgent ?? {} }} size=${14} />${watchAskedBy(watch)}</span>
          ${route ? html`<span class=${`watch-route-state ${route.tone}`}>${route.label}</span>` : html`<span>${watchDeliveryLabel(watch)}</span>`}
          <span>Added ${formatPrivacyRelativeDate(addedAt)}</span>
        </div>
      </div>
      <span class=${`privacy-item-status ${displayedWatchStatus(watch).tone}`}>
        ${displayedWatchStatus(watch).label}
      </span>
    </header>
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
    <${TabBar} tabs=${[{ key: "activity", label: "Activity" }, { key: "delivery", label: "Delivery settings" }]}
      active=${tab} onSelect=${onSelectTab} label="Watch views" />
    ${tab === "activity" ? html`
      <section class="privacy-section watch-firings">
        <header class="privacy-section-head privacy-section-head--count"><h2>Recent matches</h2><span>${rows.length}</span></header>
        <p class="watch-match-intro">Recorded matches, with their evidence and delivery status.</p>
        ${firingsError ? html`<div class="privacy-banner error" role="alert">Failed to load firings: ${firingsError}</div>` : null}
        ${egressError ? html`<div class="privacy-banner error" role="alert">Failed to load what it has sent: ${egressError}</div>` : null}
        ${firingsLoading || egressLoading ? html`<${Loading} label="Loading firings…" />`
          : rows.length ? html`<ol class="watch-match-list">${rows.map((row) => html`<${WatchFiringRow}
              key=${row.key} watchId=${watch.id} row=${row} subscriptionId=${disclosure?.subscriptionId ?? null}
              egressKnown=${egressError === null} deliveryState=${deliveryStates.get(row.sent?.id) ?? null}
              delivers=${pushDelivery.delivers || Boolean(watch.delivery)} onOpenDelivery=${() => onSelectTab("delivery")} />`)}</ol>`
          : firingsError || egressError ? null : html`<div class="watch-matches-empty"><strong>No matches yet</strong><p>This watch has not fired. Matches appear here when its condition is met.</p></div>`}
      </section>
    ` : html`<div class="watch-settings-view">
      ${watch.delivery ? html`<${WatchDeliverySection} watchId=${watch.id} delivery=${watch.delivery}
          onHookChanged=${onHookChanged} onTest=${onTestRoute} testing=${routeTesting}
          test=${routeTest} testError=${routeTestError} />`
        : html`<section class="privacy-section"><header class="privacy-section-head"><h2>When it fires</h2></header><p class="watch-settings-description">${pushDelivery.text}</p>
            <${WatchWakeBindings} bindings=${pushDelivery.bindings} />
            ${!pushDelivery.delivers ? html`<p class="privacy-subscription-note">Delivery is off. To enable it, run <code>omnesis watch deliver ${watch.name}</code>.</p>` : null}
          </section>`}
      <${WatchDisclosureSection} disclosure=${disclosure} bindings=${pushDelivery.bindings} />
      <section class="privacy-section watch-settings-records"><header class="privacy-section-head"><h2>Watch details</h2></header>
        <p class="privacy-subscription-note">${watch.name} · Added ${formatPrivacyDate(addedAt)}</p>
        <div class="watch-settings-record-links">
          ${compileRunHref ? html`<a class="watch-link" href=${compileRunHref} onClick=${(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return; event.preventDefault(); navigate(compileRunHref); }}>View compilation transcript</a>` : null}
          <a class="watch-link" href=${watchDebugHref(watch.id)} onClick=${(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return; event.preventDefault(); navigate(watchDebugHref(watch.id)); }}>View technical definition</a>
        </div>
      </section>
      <section class="privacy-section watch-settings-management"><header class="privacy-section-head"><h2>Manage watch</h2></header>
        <div class="watch-settings-actions">
          ${onRevoke && disclosure && canRevokePrivacySubscription(disclosure.status) ? html`<button type="button" class="privacy-deny-button" onClick=${onRevoke}>Revoke this watch's access</button>` : null}
          ${onPurge && disclosure && canPurgePrivacySubscription(disclosure.status) ? html`<button type="button" class="privacy-deny-button" onClick=${onPurge}>Delete this record permanently</button>` : null}
          <button type="button" class="privacy-deny-button" onClick=${onRemove}>Remove watch</button>
        </div>
      </section>
    </div>`}
    ${error ? html`<div class="privacy-banner error" role="alert">${error}</div>` : null}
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
export function InstalledWatchRoute({ watch }) {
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
  const [tab, setTab] = useState("activity");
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
  const watchId = currentWatch.id;
  const disclosure = watchDisclosure(currentWatch);
  const subscriptionId = disclosure?.subscriptionId ?? null;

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

  return html`<div class="privacy-view">
    <a class="doc-back" href="/portal/watches" onClick=${(event) => {
      event.preventDefault();
      navigate("/portal/watches");
    }}>${t("content.watches.backLink")}</a>
    <${InstalledWatchDetail}
      tab=${tab}
      onSelectTab=${setTab}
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
