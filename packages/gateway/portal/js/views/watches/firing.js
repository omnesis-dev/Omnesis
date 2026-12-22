// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One firing of a watch, told in the order it happened: what made the watch
 * fire, where the firing went — in the connected app's own name — and what the
 * agent did with it. The ids, the outbox and the runtime's trace of the event
 * are the Technical section at the end, closed until asked for.
 *
 * Everything on this page is operator-only: the subscriber's surface stops at
 * "the approved condition occurred".
 */

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";

import {
  getPrivacySubscription,
  getPrivacySubscriptionFiring,
  getWatchV2Watch,
} from "../../api.js";
import { sourceItemNoun } from "../../lib/format.js";
import { t } from "../../lib/i18n.js";
import { lazy } from "../../lib/lazy.js";
import { plainNavigation } from "../../lib/navigation.js";
import { currentPortalPath } from "../../lib/return-path.js";
import { replaceRoute } from "../../lib/router.js";
import { watchAuditHref, watchFiringPageHref, watchPageHref, watchTechnicalHref } from "../../lib/watch-paths.js";
import { documentsWithoutItems, readWatchFiringItems } from "../../lib/watch-items.js";
import { DocChip } from "../../components/doc-chip.js";
import { Loading } from "../../components/loading.js";
import {
  CallerMark,
  ExternalAgentGlyph,
  exchangeDetailPath,
  externalAgentConnectionName,
  externalAgentNarrativeName,
} from "../audit/shared.js";
import {
  PrivacyStatus,
  errorMessage,
  formatPrivacyDate,
  formatPrivacyTimeOfDay,
  privacyDateTimeAttribute,
} from "../shared/privacy-vocabulary.js";
import { WatchBreadcrumbs } from "./breadcrumbs.js";
import { connectionDeliveryRoute, firingDeliveryStatus, watchDeliveryRoute } from "./delivery.js";
import { WatchFiringItems } from "./firing-items.js";
import {
  installedWatchDocument,
  installedWatchTitle,
  privacySubscriptionDocument,
  privacySubscriptionFiringDocument,
  subscriptionSummary,
  watchDisclosure,
} from "./vocabulary.js";

// The trace reads the runtime's history and draws the event's path, which is
// the heaviest part of the page and closed by default.
const WatchFiringTrace = lazy(() => import("../watch-debug/history.js").then((m) => m.WatchFiringTrace));

// Outbox states of the wake that carries one firing to the paired integration.
function outboxStatusLabel(status) {
  switch (status) {
    case "pending": return t("content.watches.firing.statusPending");
    case "claimed": return t("content.watches.firing.statusClaimed");
    case "retry": return t("content.watches.firing.statusRetry");
    case "cancel_pending": return t("content.watches.firing.statusCancelPending");
    case "commit_authorized": return t("content.watches.firing.statusCommitAuthorized");
    case "manual_review": return t("content.watches.firing.statusManualReview");
    case "delivered": return t("content.watches.firing.statusDelivered");
    case "failed": return t("content.watches.firing.statusFailed");
    default: return t("content.watches.delivery.stateUnknown");
  }
}

/**
 * What became of this firing, as one delivery record the shared wording reads
 * (`state`, `deliveredAt` — when the app received it — `handledAt`, …).
 *
 * In order of authority: the connected app's delivery the gateway puts on
 * the firing itself (`connectionDelivery`); the watch's own list of its latest
 * firings, which an older gateway is the only one to keep; the wake outbox of
 * an agent integration, where an accepted wake is a received one. Null when
 * nothing recorded what became of it — then the page says so instead of
 * guessing from the firing's status, which only says it was handed over.
 */
export function firingDeliveryRecord(firing, watch = null) {
  if (firing?.connectionDelivery && typeof firing.connectionDelivery.state === "string") {
    return firing.connectionDelivery;
  }
  const listed = (watch?.delivery?.firings ?? []).find((entry) => entry?.firingId === firing?.id);
  if (listed) return listed;
  const outbox = firing?.delivery;
  if (!outbox) return null;
  if (outbox.status === "delivered") {
    return { state: "delivered", deliveredAt: outbox.acceptedAt ?? null };
  }
  if (outbox.status === "failed") return { state: "gave_up" };
  return { state: "sending" };
}

/** The route the firing's delivery is read against: the firing's own, else the watch's now. */
export function firingRoute(firing, watch) {
  return connectionDeliveryRoute(firing?.connectionDelivery) ?? watchDeliveryRoute(watch?.delivery);
}

/**
 * The connected app the firing went to: its identity for the logo, and its
 * name as Access shows the connection ("Claude Code 5"). From the firing's own
 * delivery record, else the watch's disclosure, else the record that
 * authorised the watch. Null for a firing of the owner's own watch.
 */
export function firingApp(firing, watch = null, subscription = null) {
  const externalAgent = firing?.connectionDelivery?.connection?.externalAgent
    ?? watchDisclosure(watch)?.externalAgent
    ?? subscription?.externalAgent
    ?? null;
  if (externalAgent) {
    const named = { externalAgent };
    return {
      externalAgent,
      name: externalAgentConnectionName(named) ?? externalAgentNarrativeName(named),
    };
  }
  const integrationName = watchDisclosure(watch)?.integrationName ?? subscription?.integrationName ?? null;
  return integrationName ? { externalAgent: {}, name: integrationName } : null;
}

function When({ at }) {
  if (!Number.isFinite(at)) return null;
  return html`<time datetime=${privacyDateTimeAttribute(at)} title=${formatPrivacyDate(at)}>${formatPrivacyDate(at)}</time>`;
}

/** The nouns the firing sentences have catalog entries for; `item` is the generic one. */
const FIRING_ITEM_NOUNS = new Set(["message", "call", "voicemail", "turn", "comment"]);

/**
 * What the firing's items are called: their sources' own noun when every item
 * sits in a document of a source that names one, and the same one; else "item".
 */
function firingItemNoun(documents, items) {
  const sourceOf = new Map(
    documents.filter((document) => typeof document?.id === "string").map((document) => [document.id, document.sourceId]),
  );
  const nouns = new Set(
    items.map((item) => {
      const sourceId = sourceOf.get(item.docId);
      return typeof sourceId === "string" && sourceId ? sourceItemNoun(sourceId) : null;
    }),
  );
  const [only] = nouns;
  return nouns.size === 1 && FIRING_ITEM_NOUNS.has(only) ? only : "item";
}

/**
 * What made the watch fire, in one sentence: the item or document it saw, or
 * how many it saw; null for a firing nothing in the corpus is behind.
 *
 * `items` is the list `readWatchFiringItems` returns. A firing about items is
 * told by them — one message of a chat, and the chat only as where it sits.
 */
export function firingMatchSentence(documents, items = []) {
  if (items.length > 0) {
    const noun = firingItemNoun(documents, items);
    if (items.length > 1) return t(`content.watches.firing.matchedItems.${noun}`, { count: items.length });
    const title = items[0].title ?? documents.find((document) => document?.id === items[0].docId)?.title?.trim();
    return title
      ? t(`content.watches.firing.matchedItemIn.${noun}`, { title })
      : t(`content.watches.firing.matchedItem.${noun}`);
  }
  if (documents.length === 0) return null;
  if (documents.length === 1) {
    const title = documents[0].title?.trim();
    return title ? t("content.watches.firing.matchedOne", { title }) : t("content.watches.firing.matchedOneUntitled");
  }
  return t("content.watches.firing.matchedMany", { count: documents.length });
}

/** What made the watch fire: the documents it saw, else the kind of thing that came true. */
function WhatHappened({ firing }) {
  const documents = Array.isArray(firing.evidenceDocuments) ? firing.evidenceDocuments : [];
  const items = readWatchFiringItems(firing.items);
  const sentence = firingMatchSentence(documents, items);
  return html`<section class="watch-firing-part" aria-labelledby="watch-firing-what">
    <h2 id="watch-firing-what">${t("content.watches.firing.whatHappened")}</h2>
    ${sentence === null
      ? html`<p class="watch-firing-note">${t("content.watches.firing.noCorpusEvidence")}</p>`
      : html`<p class="watch-firing-lede">${sentence}</p>
        <div class="watch-firing-evidence">
          <${WatchFiringItems} items=${items} documents=${documents} />
          ${documentsWithoutItems(documents, items).map((document) => html`<${DocChip}
            key=${document.id}
            documentId=${document.id}
            title=${document.title}
            sourceId=${document.sourceId}
          />`)}
        </div>`}
  </section>`;
}

/**
 * Where the firing went, as the delivery alone says it: sent, received, given
 * up on. Whether the app then asked Omnesis about it is the next section's, so
 * a handled firing reads here as the receipt it was.
 */
export function firingWhereStatus(record, options = {}) {
  if (record?.state !== "handled") return firingDeliveryStatus(record, options);
  const received = firingDeliveryStatus({ state: "delivered", deliveredAt: record.deliveredAt ?? null }, options);
  return { ...received, detail: null };
}

/** Where the firing went, in the connected app's name and with its logo. */
function WhereItWent({ firing, watch, app }) {
  const record = firingDeliveryRecord(firing, watch);
  const status = record ? firingWhereStatus(record, { route: firingRoute(firing, watch), app: app?.name ?? null }) : null;
  const caller = { externalAgent: app?.externalAgent ?? {} };
  return html`<section class="watch-firing-part" aria-labelledby="watch-firing-where">
    <h2 id="watch-firing-where">${t("content.watches.firing.whereItWent")}</h2>
    ${status
      ? html`<p class=${`watch-firing-destination is-${status.tone}`}>
          <span class="watch-firing-app-mark"><${CallerMark} caller=${caller} size=${18}
            fallback=${html`<${ExternalAgentGlyph} />`} /></span>
          <strong>${status.label}</strong>
        </p>
        ${status.detail ? html`<p class="watch-firing-note">${status.detail}</p>` : null}`
      : html`<p class="watch-firing-note">${t("content.watches.firing.noDeliveryRecord")}</p>`}
    ${firing.delivery?.lastError
      ? html`<p class="watch-firing-error" role="alert">${firing.delivery.lastError}</p>`
      : null}
  </section>`;
}

/** The Answer questions the agent asked about this firing, and how each was decided. */
function WhatTheAgentDid({ firing, app }) {
  const tasks = Array.isArray(firing.answerTasks) ? firing.answerTasks : [];
  const agent = app?.name ?? t("watches.settings.theAgent");
  return html`<section class="watch-firing-part" aria-labelledby="watch-firing-did">
    <h2 id="watch-firing-did">${t("content.watches.firing.whatAgentDid", { agent })}</h2>
    ${tasks.length === 0
      ? html`<p class="watch-firing-note">${t("content.watches.firing.noAnswerTasks", { agent })}</p>`
      : html`<ul class="watch-firing-asks">
          ${tasks.map((task) => {
            const href = exchangeDetailPath(task.conversationId, task.taskId, currentPortalPath());
            return html`<li key=${task.taskId}>
              <a class="privacy-feed-row" href=${href} onClick=${plainNavigation(href)}>
                <span class="privacy-feed-main">
                  <span class="privacy-feed-question">
                    ${typeof task.question === "string" && task.question.trim()
                      ? html`<strong>${t("content.watches.firing.agentAsked", { agent })}</strong> <span class="privacy-feed-quote">“${task.question.trim()}”</span>`
                      : html`<strong>${t("content.watches.firing.agentAskedOmnesis", { agent })}</strong>`}
                  </span>
                  <span class="privacy-feed-meta"><${PrivacyStatus} status=${task.status} quiet=${true} /></span>
                </span>
                <time class="privacy-feed-time" datetime=${privacyDateTimeAttribute(task.createdAt)}
                  title=${formatPrivacyDate(task.createdAt)}>${formatPrivacyTimeOfDay(task.createdAt)}</time>
                <span class="privacy-row-chevron" aria-hidden="true">›</span>
              </a>
            </li>`;
          })}
        </ul>`}
  </section>`;
}

/** The engineer's view of the firing: its records, the outbox, and the runtime's trace of the event. */
function FiringTechnical({ firing, watchId }) {
  const delivery = firing.delivery ?? null;
  const connection = firing.connectionDelivery ?? null;
  const seq = Number.isFinite(firing.seq) ? firing.seq : null;
  const traceable = typeof watchId === "string" && seq !== null;
  const [open, setOpen] = useState(false);
  const technicalHref = traceable ? watchTechnicalHref(watchId, seq) : null;
  return html`<details class="watch-firing-technical" onToggle=${(event) => setOpen(event.currentTarget.open)}>
    <summary><h2>${t("content.watches.tabs.technical")}</h2></summary>
    <dl class="watch-pane-rows">
      <div><dt>${t("content.watches.firing.factFiring")}</dt><dd><code>${firing.id}</code></dd></div>
      <div><dt>${t("content.watches.firing.factRecord")}</dt><dd><code>${firing.subscriptionId}</code> · ${t("content.watches.firing.revision", { revision: firing.revision })}</dd></div>
      ${seq !== null ? html`<div><dt>${t("content.watches.firing.factEvent")}</dt><dd><code>${seq}</code></dd></div>` : null}
      ${connection
        ? html`<div><dt>${t("content.watches.firing.factRoute")}</dt><dd><code>${connection.route}</code>${Number.isFinite(connection.routedAt)
            ? html` · ${formatPrivacyDate(connection.routedAt)}` : null}</dd></div>
          <div><dt>${t("content.watches.firing.factState")}</dt><dd><code>${connection.state}</code></dd></div>`
        : null}
      ${delivery || !connection
        ? html`<div><dt>${t("content.watches.firing.factOutbox")}</dt><dd>${delivery
            ? t("content.watches.firing.outboxState", { status: outboxStatusLabel(delivery.status), count: delivery.attempts })
            : t("content.watches.firing.noOutbox")}</dd></div>`
        : null}
      ${Number.isFinite(delivery?.acceptedAt)
        ? html`<div><dt>${t("content.watches.firing.factAccepted")}</dt><dd>${formatPrivacyDate(delivery.acceptedAt)}</dd></div>`
        : null}
      ${delivery?.localRunId
        ? html`<div><dt>${t("content.watches.firing.factAgentRun")}</dt><dd><code>${delivery.localRunId}</code></dd></div>`
        : null}
    </dl>
    ${traceable
      ? html`<h3 class="watch-firing-trace-title">${t("content.watches.firing.traceHeading")}</h3>
        ${open ? html`<${WatchFiringTrace} watchId=${watchId} seq=${seq} />` : null}
        <p class="watch-firing-note"><a class="watch-link" href=${technicalHref} onClick=${plainNavigation(technicalHref)}>
          ${t("content.watches.firing.openOnGraph")}</a></p>`
      : null}
  </details>`;
}

/**
 * One firing's page.
 *
 * @param watch The watch the firing belongs to, when the runtime still has it.
 * @param subscription The record that authorised the firing's egress.
 */
export function WatchFiringDetail({ firing, watch = null, subscription = null }) {
  const app = firingApp(firing, watch, subscription);
  const title = watch ? installedWatchTitle(watch) : subscriptionSummary(subscription);
  const firedAt = Number.isFinite(firing.firedAt) ? firing.firedAt : firing.createdAt;
  return html`<article class="watch-firing">
    <header class="watch-firing-head">
      <h1>${title}</h1>
      <p class="watch-firing-byline">
        ${app
          ? html`<span class="watch-firing-byline-app"><${CallerMark} caller=${{ externalAgent: app.externalAgent }} size=${14}
              fallback=${html`<${ExternalAgentGlyph} />`} />${app.name}</span>`
          : null}
        <span>${t("content.watches.firing.firedAt")} <${When} at=${firedAt} /></span>
      </p>
    </header>
    <${WhatHappened} firing=${firing} />
    <${WhereItWent} firing=${firing} watch=${watch} app=${app} />
    <${WhatTheAgentDid} firing=${firing} app=${app} />
    <${FiringTechnical} firing=${firing} watchId=${watch?.id ?? firing.watchId ?? null} />
  </article>`;
}

/** The installed watch an id names, or null when the runtime has none by it. */
async function readInstalledWatch(watchId) {
  try {
    return installedWatchDocument(await getWatchV2Watch(watchId));
  } catch {
    // Not a watch id, a watch since removed, or a runtime that could not say.
    return null;
  }
}

/**
 * Everything a firing's page shows, read from its address.
 *
 * The address names the firing under its watch. The firing itself is kept
 * by the record that authorised the watch, so the page reads the watch to
 * learn that record's id. A watch since removed can no longer say it; the
 * address then carries the record's id as `recordId`. An older address names
 * the record instead of the watch, and settles on the watch's address while
 * that watch still exists — a removed watch's firing stays where it is.
 *
 * Returns `{ watch, subscription, firing, redirectTo }`; `redirectTo` is the
 * address to settle on, or null to show this one.
 */
export async function loadWatchFiring({ ownerId, firingId, recordId = null }) {
  const named = await readInstalledWatch(ownerId);
  const watchRecord = watchDisclosure(named)?.subscriptionId ?? null;
  const watch = named && watchRecord ? named : null;
  const subscriptionId = watchRecord ?? recordId ?? ownerId;
  const [subscriptionPayload, firingPayload] = await Promise.all([
    // The record's own summary names a watch that is gone; the firing does
    // not depend on it.
    watch ? Promise.resolve(null) : getPrivacySubscription(subscriptionId).catch(() => null),
    getPrivacySubscriptionFiring(subscriptionId, firingId),
  ]);
  const firing = privacySubscriptionFiringDocument(firingPayload);
  if (!firing) throw new Error(t("content.watches.firing.incompleteResponse"));
  const subscription = subscriptionPayload ? privacySubscriptionDocument(subscriptionPayload) : null;
  const owner = watch?.id ?? subscription?.watchId ?? firing.watchId ?? null;
  if (!watch && owner && owner !== ownerId && await readInstalledWatch(owner)) {
    return { watch: null, subscription, firing, redirectTo: watchFiringPageHref(owner, firingId, subscriptionId) };
  }
  return { watch, subscription, firing, redirectTo: null };
}

export function WatchFiringRoute({ ownerId, firingId, recordId = null }) {
  const [state, setState] = useState({ loading: true, error: null, watch: null, subscription: null, firing: null });
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setState({ loading: true, error: null, watch: null, subscription: null, firing: null });
    loadWatchFiring({ ownerId, firingId, recordId }).then(({ watch, subscription, firing, redirectTo }) => {
      if (generation.current !== current) return;
      // A record's address settles on its watch's, so the breadcrumbs and the
      // way back go up the one tree of watches.
      if (redirectTo) replaceRoute(redirectTo);
      else setState({ loading: false, error: null, watch, subscription, firing });
    }).catch((err) => {
      if (generation.current === current) {
        setState({ loading: false, error: errorMessage(err), watch: null, subscription: null, firing: null });
      }
    });
    return () => {
      if (generation.current === current) generation.current += 1;
    };
  }, [ownerId, firingId, recordId]);

  const { watch, subscription, firing } = state;
  const watchLabel = watch ? installedWatchTitle(watch) : subscription ? subscriptionSummary(subscription) : null;
  const firedAt = firing ? (Number.isFinite(firing.firedAt) ? firing.firedAt : firing.createdAt) : null;
  // A firing read without its watch outlived it: the watch's page is gone,
  // and what remains of the watch is its activity in Audit.
  const removedWatchId = !state.loading && firing && !watch ? subscription?.watchId ?? firing.watchId ?? ownerId : null;
  const trail = [
    { label: watchLabel, href: removedWatchId ? null : watchPageHref(watch?.id ?? ownerId) },
    { label: firing ? t("content.watches.firing.crumb", { time: formatPrivacyTimeOfDay(firedAt) }) : t("content.watches.firing.crumbLoading") },
  ];
  const auditHref = removedWatchId ? watchAuditHref(removedWatchId) : null;

  return html`<div class="privacy-view">
    <${WatchBreadcrumbs} trail=${trail} />
    ${state.loading ? html`<${Loading} variant="detail" label=${t("content.watches.firing.loading")} />` : null}
    ${auditHref
      ? html`<p class="privacy-banner watch-firing-removed">${t("content.watches.firing.watchRemoved")}
          <a class="watch-link" href=${auditHref} onClick=${plainNavigation(auditHref)}>${t("content.watches.seeInAudit")}</a></p>`
      : null}
    ${!state.loading && firing
      ? html`<${WatchFiringDetail} firing=${firing} watch=${watch} subscription=${subscription} />`
      : null}
    ${!state.loading && !firing && state.error
      ? html`<div class="privacy-banner error" role="alert">${t("content.watches.firing.loadFailed", { error: state.error })}</div>`
      : null}
  </div>`;
}
