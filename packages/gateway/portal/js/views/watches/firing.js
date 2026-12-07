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
import { t } from "../../lib/i18n.js";
import { lazy } from "../../lib/lazy.js";
import { navigate, replaceRoute } from "../../lib/router.js";
import { watchFiringPageHref, watchPageHref, watchTechnicalHref } from "../../lib/watch-paths.js";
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
import { connectionDeliveryRoute, firingDeliveryStatus } from "./delivery.js";
import {
  installedWatchDocument,
  installedWatchRequest,
  installedWatchSummary,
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

function plainNavigation(href) {
  return (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate(href);
  };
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
  return connectionDeliveryRoute(firing?.connectionDelivery) ?? watch?.delivery?.route ?? null;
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

/** What made the watch fire: the documents it read, else the kind of thing that came true. */
function WhatHappened({ firing, condition }) {
  const documents = Array.isArray(firing.evidenceDocuments) ? firing.evidenceDocuments : [];
  return html`<section class="watch-firing-part" aria-labelledby="watch-firing-what">
    <h2 id="watch-firing-what">${t("content.watches.firing.whatHappened")}</h2>
    ${condition ? html`<p class="watch-firing-lede">${t("content.watches.firing.matched", { condition })}</p>` : null}
    ${documents.length === 0
      ? html`<p class="watch-firing-note">${t("content.watches.firing.noCorpusEvidence")}</p>`
      : html`<div class="watch-firing-evidence">
          ${documents.map((document) => html`<${DocChip}
            key=${document.id}
            documentId=${document.id}
            title=${document.title}
            sourceId=${document.sourceId}
          />`)}
        </div>`}
  </section>`;
}

/** Where the firing went, in the connected app's name and with its logo. */
function WhereItWent({ firing, watch, app }) {
  const record = firingDeliveryRecord(firing, watch);
  const status = record ? firingDeliveryStatus(record, { route: firingRoute(firing, watch), app: app?.name ?? null }) : null;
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
            const href = exchangeDetailPath(task.conversationId, task.taskId);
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
  const disclosure = watchDisclosure(watch);
  const app = firingApp(firing, watch, subscription);
  const title = watch ? installedWatchSummary(watch) : subscriptionSummary(subscription);
  const condition = disclosure?.interpretation || (watch ? installedWatchRequest(watch) : null);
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
    <${WhatHappened} firing=${firing} condition=${condition} />
    <${WhereItWent} firing=${firing} watch=${watch} app=${app} />
    <${WhatTheAgentDid} firing=${firing} app=${app} />
    <${FiringTechnical} firing=${firing} watchId=${watch?.id ?? firing.watchId ?? null} />
  </article>`;
}

/**
 * Which watch and record a firing address names. The address carries the
 * watch's id; an older link carries the id of the record that authorised the
 * watch instead, and resolves to the same firing under its watch.
 */
async function resolveFiringOwner(ownerId) {
  try {
    const watch = installedWatchDocument(await getWatchV2Watch(ownerId));
    const subscriptionId = watchDisclosure(watch)?.subscriptionId ?? null;
    if (watch && subscriptionId) return { watch, subscriptionId };
  } catch {
    // Not a watch id, or a runtime that could not say: try it as a record.
  }
  return { watch: null, subscriptionId: ownerId };
}

export function WatchFiringRoute({ ownerId, firingId }) {
  const [state, setState] = useState({ loading: true, error: null, watch: null, subscription: null, firing: null });
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setState({ loading: true, error: null, watch: null, subscription: null, firing: null });
    (async () => {
      const { watch, subscriptionId } = await resolveFiringOwner(ownerId);
      const [subscriptionPayload, firingPayload] = await Promise.all([
        watch ? Promise.resolve(null) : getPrivacySubscription(subscriptionId),
        getPrivacySubscriptionFiring(subscriptionId, firingId),
      ]);
      const firing = privacySubscriptionFiringDocument(firingPayload);
      if (!firing) throw new Error(t("content.watches.firing.incompleteResponse"));
      const subscription = subscriptionPayload ? privacySubscriptionDocument(subscriptionPayload) : null;
      // A record's address settles on its watch's, so the breadcrumbs and the
      // way back go up the one tree of watches.
      const owner = watch?.id ?? subscription?.watchId ?? firing.watchId ?? null;
      if (!watch && owner && owner !== ownerId) {
        if (generation.current === current) replaceRoute(watchFiringPageHref(owner, firingId));
        return;
      }
      if (generation.current === current) {
        setState({ loading: false, error: null, watch, subscription, firing });
      }
    })().catch((err) => {
      if (generation.current === current) {
        setState({ loading: false, error: errorMessage(err), watch: null, subscription: null, firing: null });
      }
    });
    return () => {
      if (generation.current === current) generation.current += 1;
    };
  }, [ownerId, firingId]);

  const { watch, subscription, firing } = state;
  const watchLabel = watch ? installedWatchSummary(watch) : subscription ? subscriptionSummary(subscription) : null;
  const firedAt = firing ? (Number.isFinite(firing.firedAt) ? firing.firedAt : firing.createdAt) : null;
  const trail = [
    { label: watchLabel, href: watchPageHref(watch?.id ?? ownerId) },
    { label: firing ? t("content.watches.firing.crumb", { time: formatPrivacyTimeOfDay(firedAt) }) : t("content.watches.firing.crumbLoading") },
  ];

  return html`<div class="privacy-view">
    <${WatchBreadcrumbs} trail=${trail} />
    ${state.loading ? html`<${Loading} label=${t("content.watches.firing.loading")} />` : null}
    ${!state.loading && firing
      ? html`<${WatchFiringDetail} firing=${firing} watch=${watch} subscription=${subscription} />`
      : null}
    ${!state.loading && !firing && state.error
      ? html`<div class="privacy-banner error" role="alert">${t("content.watches.firing.loadFailed", { error: state.error })}</div>`
      : null}
  </div>`;
}
